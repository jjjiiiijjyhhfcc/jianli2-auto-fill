import os
import json
import time
import uuid
import sqlite3
import hashlib
import datetime
import urllib.parse
import threading
import requests
from bs4 import BeautifulSoup
import openai

# ── 配置 ──────────────────────────────────────────────────────────────
API_KEY = os.getenv("API_KEY", "sk-acc82e6df5bcebda9cd2c2e4e5363a362bd6ae9957c5916f5026f2895666829d")
API_BASE = os.getenv("API_BASE", "https://df.dawnloadai.com:8443/v1")
MODEL = os.getenv("MODEL", "MiniMax-M2.7-highspeed")

# 限流配置
MAX_LLM_CALLS_PER_SCRAPE = 50  # 单次抓取最大 LLM 调用次数
SCRAPE_TIMEOUT_SECONDS = 300   # 抓取超时时间（秒）
INSTANCE_ID = os.getenv("INSTANCE_ID", str(uuid.uuid4())[:8])  # 实例唯一ID

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                  "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
}

SEARCH_QUERIES = [
    # 技术类
    "前端开发工程师 招聘 2025",
    "Java后端开发 招聘 2025",
    "Python开发 招聘 2025",
    "C++开发 招聘 2025",
    "Go语言开发 招聘 2025",
    "人工智能算法 招聘 2025",
    "数据分析师 招聘 2025",
    "测试开发工程师 招聘 2025",
    "运维工程师 招聘 2025",
    "网络安全工程师 招聘 2025",
    "嵌入式开发 招聘 2025",
    "硬件工程师 招聘 2025",
    # 产品/设计类
    "产品经理 招聘 2025",
    "UI设计师 招聘 2025",
    "UX设计师 招聘 2025",
    "视觉设计师 招聘 2025",
    # 运营/职能类
    "运营专员 招聘 2025",
    "市场营销 招聘 2025",
    "人力资源 招聘 2025",
    "行政助理 招聘 2025",
    # 管培生
    "管培生 招聘 2025届",
    "储备干部 招聘 2025",
    # 国企央企专项
    "央企 国企 招聘 2025",
    "国家电网 招聘 2025",
    "中国石化 招聘 2025",
    "中国建筑 招聘 2025",
    "银行 招聘 2025 应届生",
    # 特定城市
    "北京 招聘 2025",
    "上海 招聘 2025",
    "深圳 招聘 2025",
    "杭州 招聘 2025",
    "成都 招聘 2025",
]

DB_PATH = os.path.join(os.path.dirname(__file__), "jobs.db")


# ── 数据库 ────────────────────────────────────────────────────────────
def get_db():
    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA journal_mode=WAL")
    return db


def init_db():
    db = get_db()

    # 检查并添加缺失的列
    try:
        db.execute("SELECT last_seen_at FROM jobs LIMIT 1")
    except sqlite3.OperationalError:
        db.execute("ALTER TABLE jobs ADD COLUMN last_seen_at TEXT")

    try:
        db.execute("SELECT instance_id FROM scrape_log LIMIT 1")
    except sqlite3.OperationalError:
        db.execute("ALTER TABLE scrape_log ADD COLUMN instance_id TEXT DEFAULT ''")

    try:
        db.execute("SELECT error_msg FROM scrape_log LIMIT 1")
    except sqlite3.OperationalError:
        db.execute("ALTER TABLE scrape_log ADD COLUMN error_msg TEXT DEFAULT ''")

    db.executescript("""
    CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        company TEXT NOT NULL,
        tags TEXT DEFAULT '[]',
        credit INTEGER DEFAULT 800,
        match_score INTEGER DEFAULT 70,
        source TEXT DEFAULT '',
        city TEXT DEFAULT '',
        edu TEXT DEFAULT '不限',
        path TEXT DEFAULT 'major',
        salary TEXT DEFAULT '',
        desc TEXT DEFAULT '',
        url TEXT DEFAULT '',
        apply_url TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        updated_at TEXT DEFAULT (datetime('now')),
        last_seen_at TEXT DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_title ON jobs(title);
    CREATE INDEX IF NOT EXISTS idx_jobs_company ON jobs(company);
    CREATE INDEX IF NOT EXISTS idx_jobs_city ON jobs(city);
    CREATE INDEX IF NOT EXISTS idx_jobs_path ON jobs(path);
    CREATE INDEX IF NOT EXISTS idx_jobs_apply_url ON jobs(apply_url);
    CREATE INDEX IF NOT EXISTS idx_jobs_match_score ON jobs(match_score);
    CREATE INDEX IF NOT EXISTS idx_jobs_credit ON jobs(credit);
    CREATE INDEX IF NOT EXISTS idx_jobs_last_seen ON jobs(last_seen_at);

    CREATE TABLE IF NOT EXISTS scrape_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT DEFAULT (datetime('now')),
        finished_at TEXT,
        engine TEXT DEFAULT '',
        query_count INTEGER DEFAULT 0,
        jobs_found INTEGER DEFAULT 0,
        jobs_new INTEGER DEFAULT 0,
        status TEXT DEFAULT 'running',
        instance_id TEXT DEFAULT '',
        error_msg TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS scrape_lock (
        id INTEGER PRIMARY KEY,
        locked_by TEXT DEFAULT '',
        locked_at TEXT DEFAULT '',
        expires_at TEXT DEFAULT '',
        UNIQUE(id)
    );
    """)
    db.commit()
    db.close()


# ── 分布式锁 ────────────────────────────────────────────────────────
def acquire_scrape_lock(timeout_minutes=30):
    """尝试获取抓取锁，防止多实例冲突"""
    db = get_db()
    now = datetime.datetime.now()
    expires = now + datetime.timedelta(minutes=timeout_minutes)

    # 尝试插入锁
    try:
        db.execute("""
            INSERT INTO scrape_lock (id, locked_by, locked_at, expires_at)
            VALUES (1, ?, ?, ?)
        """, (INSTANCE_ID, now.isoformat(), expires.isoformat()))
        db.commit()
        db.close()
        return True
    except sqlite3.IntegrityError:
        # 锁已存在，检查是否过期
        row = db.execute("SELECT * FROM scrape_lock WHERE id=1").fetchone()
        if row:
            expires_at = datetime.datetime.fromisoformat(row["expires_at"])
            if now > expires_at:
                # 锁已过期，更新
                db.execute("""
                    UPDATE scrape_lock
                    SET locked_by=?, locked_at=?, expires_at=?
                    WHERE id=1
                """, (INSTANCE_ID, now.isoformat(), expires.isoformat()))
                db.commit()
                db.close()
                return True
        db.close()
        return False


def release_scrape_lock():
    """释放抓取锁"""
    db = get_db()
    db.execute("DELETE FROM scrape_lock WHERE locked_by=?", (INSTANCE_ID,))
    db.commit()
    db.close()


def get_scrape_lock_status():
    """获取锁状态"""
    db = get_db()
    row = db.execute("SELECT * FROM scrape_lock WHERE id=1").fetchone()
    db.close()
    if row:
        return {
            "locked": True,
            "locked_by": row["locked_by"],
            "locked_at": row["locked_at"],
            "expires_at": row["expires_at"],
            "is_mine": row["locked_by"] == INSTANCE_ID
        }
    return {"locked": False}


def job_fingerprint(job):
    raw = f"{job.get('title','')}@{job.get('company','')}@{job.get('city','')}"
    return hashlib.md5(raw.encode()).hexdigest()[:16]


def upsert_jobs(jobs):
    db = get_db()
    new_count = 0
    now = datetime.datetime.now().isoformat()
    for job in jobs:
        fp = job_fingerprint(job)
        existing = db.execute("SELECT id FROM jobs WHERE id=?", (fp,)).fetchone()
        tags = json.dumps(job.get("tags", []), ensure_ascii=False)
        apply_url = job.get("apply_url") or job.get("url") or ""
        if existing:
            db.execute("""UPDATE jobs SET title=?, company=?, tags=?, credit=?, match_score=?,
                          source=?, city=?, edu=?, path=?, salary=?, `desc`=?, url=?, apply_url=?,
                          updated_at=?, last_seen_at=?
                          WHERE id=?""",
                       (job.get("title"), job.get("company"), tags,
                        job.get("credit", 800), job.get("match", 70),
                        job.get("source", ""), job.get("city", ""), job.get("edu", "不限"),
                        job.get("path", "major"), job.get("salary", ""),
                        job.get("desc", ""), job.get("url", ""), apply_url, now, now, fp))
        else:
            db.execute("""INSERT INTO jobs (id,title,company,tags,credit,match_score,
                          source,city,edu,path,salary,`desc`,url,apply_url,created_at,updated_at,last_seen_at)
                          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                       (fp, job.get("title"), job.get("company"), tags,
                        job.get("credit", 800), job.get("match", 70),
                        job.get("source", ""), job.get("city", ""), job.get("edu", "不限"),
                        job.get("path", "major"), job.get("salary", ""),
                        job.get("desc", ""), job.get("url", ""), apply_url, now, now, now))
            new_count += 1
    db.commit()
    db.close()
    return new_count


def mark_stale_jobs(days=7):
    """标记长期未更新的岗位为过期（用于清理）"""
    db = get_db()
    cutoff = (datetime.datetime.now() - datetime.timedelta(days=days)).isoformat()
    stale = db.execute("""
        UPDATE jobs
        SET tags = '["已过期"]'
        WHERE last_seen_at < ? AND tags NOT LIKE '%已过期%'
    """, (cutoff,)).rowcount
    db.commit()
    db.close()
    return stale


# ── 工具函数 ────────────────────────────────────────────────────────
def resolve_baidu_redirect(baidu_link):
    """从百度重定向链接中提取真实URL"""
    if not baidu_link or "baidu.com/link?url=" not in baidu_link:
        return baidu_link
    try:
        # 用 HEAD 请求快速获取最终 URL
        resp = requests.head(baidu_link, headers=HEADERS, timeout=8, allow_redirects=True)
        return resp.url
    except Exception:
        # 备用：从URL参数中直接提取
        try:
            parsed = urllib.parse.urlparse(baidu_link)
            params = urllib.parse.parse_qs(parsed.query)
            if "url" in params:
                import re
                raw_url = params["url"][0]
                # 可能已编码
                return urllib.parse.unquote(raw_url)
        except Exception:
            pass
        return baidu_link


def baidu_search(query, num=10):
    encoded = urllib.parse.quote(query)
    url = f"https://www.baidu.com/s?wd={encoded}&rn={num}"
    try:
        resp = requests.get(url, headers=HEADERS, timeout=10)
        resp.raise_for_status()
    except requests.RequestException as exc:
        print(f"[scraper] baidu search failed for '{query}': {exc}")
        return []

    soup = BeautifulSoup(resp.text, "lxml")
    results = []

    # 新版百度结构
    for item in soup.select(".result.c-container, .c-container[newmod], div[newmod]"):
        title_el = item.select_one("h3")
        if not title_el:
            continue
        link = title_el.select_one("a")
        if not link:
            continue
        href = link.get("href", "")

        # 提取真实URL
        real_url = resolve_baidu_redirect(href)

        title = title_el.get_text(strip=True)

        # 提取摘要（多种选择器兼容）
        abstract = ""
        for sel in [".c-abstract", ".content-right_8Zs40", "div[strategy-data-abstract]",
                    "span.content-right", ".c-span-last"]:
            el = item.select_one(sel)
            if el:
                abstract = el.get_text(strip=True)
                break

        # 过滤广告
        if any(kw in title.lower() for kw in ["广告", "推广", "广告位"]):
            continue
        if not abstract:
            abstract = item.get_text(strip=True)
            if len(abstract) > 200:
                abstract = abstract[:200]

        results.append({"title": title, "abstract": abstract, "url": real_url})
    return results


def sogou_search(query, num=10):
    encoded = urllib.parse.quote(query)
    url = f"https://www.sogou.com/web?query={encoded}&num={num}"
    try:
        resp = requests.get(url, headers=HEADERS, timeout=10)
        resp.raise_for_status()
    except requests.RequestException as exc:
        print(f"[scraper] sogou search failed for '{query}': {exc}")
        return []

    soup = BeautifulSoup(resp.text, "lxml")
    results = []
    for item in soup.select("div.vrwrap, div.rb, div.vr-result"):
        title_el = item.select_one("h3 a, h3")
        if not title_el:
            continue
        title = title_el.get_text(strip=True)
        abstract_el = item.select_one("p.str_time_info, div.str-text-info, p.description, div.img-info")
        abstract = abstract_el.get_text(strip=True) if abstract_el else ""
        if not abstract:
            abstract = item.get_text(strip=True)
            if len(abstract) > 200:
                abstract = abstract[:200]
        href = title_el.get("href", "") if title_el.name == "a" else title_el.select_one("a")
        if href and hasattr(href, "get"):
            href = href.get("href", "")
        if href and not href.startswith("http"):
            href = "https://www.sogou.com" + href
        if not href:
            continue
        # 过滤广告
        if any(kw in title for kw in ["广告", "推广"]):
            continue
        results.append({"title": title, "abstract": abstract, "url": href})
    return results


# ── 政府公共招聘网 (job.mohrss.gov.cn) ──────────────────────────────────
def mohrss_search(keyword, page=1, page_size=20):
    """人社部中国公共招聘网 - 反爬较弱"""
    try:
        url = f"https://job.mohrss.gov.cn/s/notice/search"
        params = {
            "noticekeyword": keyword,
            "pageNo": page,
            "pageSize": page_size,
        }
        resp = requests.get(url, params=params, headers=HEADERS, timeout=10)
        if resp.status_code != 200:
            return []
        data = resp.json() if resp.headers.get("content-type", "").startswith("application/json") else {}
        records = data.get("result", {}).get("records", []) if isinstance(data, dict) else []
        results = []
        for item in records:
            title = item.get("noticeTitle", "")
            company = item.get("orgName", "")
            publish_date = item.get("publishDate", "")
            url = item.get("detailUrl", "") or item.get("noticeUrl", "")
            if title and company:
                results.append({
                    "title": title,
                    "abstract": f"发布单位: {company} | 发布日期: {publish_date} | {item.get('noticeContent', '')[:200]}",
                    "url": url if url.startswith("http") else f"https://job.mohrss.gov.cn{url}",
                })
        print(f"[scraper] mohrss got {len(results)} results for '{keyword}'")
        return results
    except Exception as exc:
        print(f"[scraper] mohrss search failed: {exc}")
        return []


# ── 24365 就业平台 ─────────────────────────────────────────────────
def ncss_search(keyword, page=1):
    """教育部24365大学生就业服务平台"""
    try:
        url = f"https://www.ncss.org.cn/api/jobs/search"
        params = {"keyword": keyword, "page": page, "size": 20}
        resp = requests.get(url, params=params, headers=HEADERS, timeout=10)
        if resp.status_code != 200:
            return []
        data = resp.json() if "application/json" in resp.headers.get("content-type", "") else {}
        jobs = data.get("data", {}).get("list", []) if isinstance(data, dict) else []
        results = []
        for item in jobs:
            title = item.get("jobname", "") or item.get("positionName", "")
            company = item.get("companyname", "") or item.get("enterpriseName", "")
            abstract = item.get("jobdescription", "") or item.get("positionDescription", "") or str(item)
            url = item.get("joburl", "") or item.get("positionUrl", "") or ""
            if title:
                results.append({
                    "title": title,
                    "abstract": f"{company} | {abstract[:200]}",
                    "url": url if url.startswith("http") else f"https://www.ncss.org.cn{url}",
                })
        print(f"[scraper] ncss got {len(results)} results for '{keyword}'")
        return results
    except Exception as exc:
        print(f"[scraper] ncss search failed: {exc}")
        return []


# ── 国聘网 (guopin.com) ─────────────────────────────────────────────
def guopin_search(keyword, page=1, page_size=20):
    """国聘网 - 央企国企招聘信息平台"""
    try:
        url = f"https://gate.guopin.com/poizon-web/api/search/job"
        params = {"keyWord": keyword, "page": page, "pageSize": page_size}
        headers = {**HEADERS, "Referer": "https://www.guopin.com/"}
        resp = requests.get(url, params=params, headers=headers, timeout=10)
        if resp.status_code != 200:
            return []
        data = resp.json() if "application/json" in resp.headers.get("content-type", "") else {}
        records = data.get("data", {}).get("list", []) if isinstance(data, dict) else []
        results = []
        for item in records:
            title = item.get("jobName", "") or item.get("positionName", "")
            company = item.get("companyName", "") or item.get("enterpriseName", "")
            salary = item.get("salary", "")
            city = item.get("city", "")
            edu = item.get("education", "")
            abstract = f"薪资: {salary} | 城市: {city} | 学历: {edu}"
            url = item.get("jobUrl", "") or item.get("positionUrl", "") or ""
            if title:
                results.append({
                    "title": title,
                    "abstract": f"{company} | {abstract}",
                    "url": url if url.startswith("http") else f"https://www.guopin.com{url}",
                })
        print(f"[scraper] guopin got {len(results)} results for '{keyword}'")
        return results
    except Exception as exc:
        print(f"[scraper] guopin search failed: {exc}")
        return []


# ── 应届生求职网 ───────────────────────────────────────────────────
def yjsjob_search(keyword, page=1):
    """应届生求职网 - 专门面向应届生"""
    try:
        url = f"https://www.yjsjob.com/job/search"
        params = {"keyword": keyword, "page": page}
        resp = requests.get(url, params=params, headers=HEADERS, timeout=10)
        if resp.status_code != 200:
            return []
        soup = BeautifulSoup(resp.text, "lxml")
        results = []
        for item in soup.select("div.job-list div.job-info"):
            title_el = item.select_one("h2 a, h3 a, a.job-title")
            title = title_el.get_text(strip=True) if title_el else ""
            company_el = item.select_one("span.company-name, div.company")
            company = company_el.get_text(strip=True) if company_el else ""
            abstract_el = item.select_one("p.salary, div.salary")
            salary = abstract_el.get_text(strip=True) if abstract_el else ""
            url = title_el.get("href", "") if title_el else ""
            if title:
                results.append({
                    "title": title,
                    "abstract": f"{company} | 薪资: {salary}",
                    "url": url if url.startswith("http") else f"https://www.yjsjob.com{url}",
                })
        print(f"[scraper] yjsjob got {len(results)} results for '{keyword}'")
        return results
    except Exception as exc:
        print(f"[scraper] yjsjob search failed: {exc}")
        return []


def weixin_search_via_sogou(query, num=10):
    encoded = urllib.parse.quote(query)
    url = f"https://weixin.sogou.com/weixin?type=2&query={encoded}&ie=utf8&s_from=input&_sug_=n"
    try:
        headers = {**HEADERS, "Referer": "https://weixin.sogou.com/"}
        resp = requests.get(url, headers=headers, timeout=10)
        resp.raise_for_status()
    except requests.RequestException as exc:
        print(f"[scraper] weixin search failed for '{query}': {exc}")
        return []

    soup = BeautifulSoup(resp.text, "lxml")
    results = []
    for item in soup.select("div.news-box li, div.news-list li, ul.list-unstyled li"):
        title_el = item.select_one("h3 a, h3")
        if not title_el:
            continue
        title = title_el.get_text(strip=True)
        abstract_el = item.select_one("p.txt-info, p.description, div.txt-info")
        abstract = abstract_el.get_text(strip=True) if abstract_el else ""
        if not abstract:
            abstract = item.get_text(strip=True)
        # 微信文章的真实URL
        href_el = item.select_one("h3 a, a.news-url")
        href = ""
        if href_el:
            href = href_el.get("href", "")
        results.append({"title": title, "abstract": abstract, "url": href})
    return results


# ── LLM 提取 ─────────────────────────────────────────────────────────
def extract_jobs_with_llm(search_results):
    if not search_results:
        return []

    client = openai.OpenAI(api_key=API_KEY, base_url=API_BASE)
    text_block = "\n\n".join(
        f"【{i+1}】{r['title']}\n{r['abstract']}\nURL: {r['url']}"
        for i, r in enumerate(search_results)
    )

    prompt = f"""你是一个招聘信息提取助手。从以下搜索结果中提取真实的招聘岗位信息。

搜索结果：
{text_block}

请提取岗位信息，每个岗位包含以下字段，以 JSON 数组格式返回：
- title: 职位名称
- company: 公司名称（精确名称，不要加"有限公司"等后缀的重复描述）
- tags: 公司标签数组（如"央企""国企""上市""大型""外企""民营""初创"等，没有则为空数组）
- credit: 公司信用分（0-1000的整数，根据公司知名度和规模估算，知名大厂900+，央国企950+）
- match: 人岗匹配度（60-95的整数，根据岗位与搜索关键词的相关性估算）
- source: 信息来源平台（如"Boss直聘""企业官网""智联招聘""拉勾网""国聘""高校就业网""微信公众号"等）
- city: 主要工作城市（精确到城市名，如"北京""上海""深圳"，不要加"市"字）
- edu: 学历要求（博士/硕士/本科/大专/不限）
- salary: 薪资范围（如"15k-25k""面议""30w-50w/年"，没有则为空字符串）
- path: 求职路径分类（major/nolimit/soe/role/industry）
- desc: 岗位核心职责描述（50-100字，概括主要工作内容和技能要求）
- apply_url: 报名/投递链接（如果有明确的企业招聘官网投递链接则填入，否则填入来源平台链接，没有则为空字符串）

重要：
1. apply_url 必须尽量从搜索结果的 URL 或摘要中提取真实可访问的投递链接
2. 如果是Boss直聘、智联招聘等平台职位，apply_url 应为原始职位详情页URL（不是百度重定向URL）
3. 如果是微信文章，apply_url 应为文章正文链接
4. 只返回有效的招聘岗位，忽略广告和推广内容
5. 不要提取重复岗位
6. 只输出JSON数组，不要输出任何其他内容"""

    try:
        resp = client.chat.completions.create(
            model=MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            max_tokens=4096,
            timeout=60,
        )
        content = resp.choices[0].message.content.strip()
        # 去掉 markdown 代码块
        if content.startswith("```"):
            content = content.split("\n", 1)[-1]
            if content.endswith("```"):
                content = content[:-3]
            content = content.strip()
        jobs = json.loads(content)
        if isinstance(jobs, list):
            return jobs
    except (json.JSONDecodeError, Exception) as exc:
        print(f"[scraper] LLM extraction error: {exc}")
    return []


def analyze_resume_with_llm(resume_text):
    """用 LLM 分析简历，提取结构化画像"""
    client = openai.OpenAI(api_key=API_KEY, base_url=API_BASE)
    prompt = f"""你是一个专业的简历分析助手。请分析以下简历内容，提取结构化信息。

简历内容：
{resume_text}

请以 JSON 格式返回以下字段：
- name: 姓名
- major: 专业
- edu: 最高学历（大专/本科/硕士/博士）
- batch: 毕业批次（如"2025届"，社招填"社招"）
- skills: 技能数组
- summary: 一句话简历亮点总结
- experience_years: 工作年限（整数，应届填0）
- target_positions: 适合的岗位方向数组（如["前端开发","全栈工程师"]）
- target_cities: 期望城市数组
- target_industries: 期望行业数组

只输出JSON，不要输出其他内容。"""

    try:
        resp = client.chat.completions.create(
            model=MODEL,
            messages=[{"role": "user", "content": prompt}],
            temperature=0.3,
            max_tokens=2048,
            timeout=60,
        )
        content = resp.choices[0].message.content.strip()
        if content.startswith("```"):
            content = content.split("\n", 1)[-1]
            if content.endswith("```"):
                content = content[:-3]
        return json.loads(content.strip())
    except Exception as exc:
        print(f"[scraper] resume analysis error: {exc}")
        return None


# ── 完整抓取流程 ─────────────────────────────────────────────────────
def run_full_scrape():
    """完整抓取流程（带分布式锁、超时控制、LLM调用限制）"""
    start_time = time.time()

    # 尝试获取分布式锁
    if not acquire_scrape_lock(timeout_minutes=30):
        lock_status = get_scrape_lock_status()
        print(f"[scraper] 抓取锁被占用: {lock_status['locked_by']}，退出")
        return {"error": "抓取任务正在其他实例执行中", "lock": lock_status}

    try:
        db = get_db()
        log_id = db.execute(
            "INSERT INTO scrape_log (engine, query_count, status, instance_id) VALUES ('baidu+weixin+mohrss+ncss+guopin', ?, 'running', ?)",
            (len(SEARCH_QUERIES), INSTANCE_ID)
        ).lastrowid
        db.commit()
        db.close()

        all_jobs = []
        seen = set()
        errors = []
        llm_call_count = 0

        # 搜索引擎来源
        search_engines = [
            ("baidu", baidu_search),
            ("weixin", weixin_search_via_sogou),
        ]

        # 政府平台来源
        gov_engines = [
            ("mohrss", mohrss_search),
            ("ncss", ncss_search),
            ("guopin", guopin_search),
        ]

        # 第一阶段：搜索引擎抓取（限制关键词数量以控制LLM调用）
        search_keywords = SEARCH_QUERIES[:20]  # 最多20个关键词
        print(f"[scraper] === 阶段1: 搜索引擎抓取 ({len(search_keywords)} 个关键词) ===")
        for query in search_keywords:
            # 检查超时
            if time.time() - start_time > SCRAPE_TIMEOUT_SECONDS:
                print("[scraper] 达到超时限制，停止抓取")
                break

            for engine_name, engine_fn in search_engines:
                # 检查LLM调用次数限制
                if llm_call_count >= MAX_LLM_CALLS_PER_SCRAPE:
                    print(f"[scraper] 达到LLM调用限制({MAX_LLM_CALLS_PER_SCRAPE})，停止抓取")
                    break

                print(f"[scraper] {engine_name} searching: {query}")
                try:
                    results = engine_fn(query)
                    print(f"[scraper]   got {len(results)} results")
                    if results:
                        jobs = extract_jobs_with_llm(results)
                        llm_call_count += 1
                        print(f"[scraper]   extracted {len(jobs)} jobs (LLM calls: {llm_call_count})")
                        for job in jobs:
                            key = (job.get("title", ""), job.get("company", ""))
                            if key not in seen:
                                seen.add(key)
                                all_jobs.append(job)
                except Exception as exc:
                    print(f"[scraper]   error: {exc}")
                    errors.append(f"{engine_name}:{query} - {exc}")
                time.sleep(2)  # 避免被封

            if llm_call_count >= MAX_LLM_CALLS_PER_SCRAPE:
                break

        # 第二阶段：政府平台抓取（精选关键词）
        print(f"[scraper] === 阶段2: 政府平台抓取 ===")
        gov_keywords = ["前端开发", "Python开发", "数据分析师", "产品经理", "算法工程师"]
        for keyword in gov_keywords:
            if time.time() - start_time > SCRAPE_TIMEOUT_SECONDS:
                print("[scraper] 达到超时限制，停止抓取")
                break
            if llm_call_count >= MAX_LLM_CALLS_PER_SCRAPE:
                print(f"[scraper] 达到LLM调用限制({MAX_LLM_CALLS_PER_SCRAPE})，停止抓取")
                break

            for engine_name, engine_fn in gov_engines:
                print(f"[scraper] {engine_name} searching: {keyword}")
                try:
                    results = engine_fn(keyword)
                    print(f"[scraper]   got {len(results)} results")
                    if results:
                        jobs = extract_jobs_with_llm(results)
                        llm_call_count += 1
                        print(f"[scraper]   extracted {len(jobs)} jobs (LLM calls: {llm_call_count})")
                        for job in jobs:
                            key = (job.get("title", ""), job.get("company", ""))
                            if key not in seen:
                                seen.add(key)
                                all_jobs.append(job)
                except Exception as exc:
                    print(f"[scraper]   error: {exc}")
                    errors.append(f"{engine_name}:{keyword} - {exc}")
                time.sleep(1)

        new_count = upsert_jobs(all_jobs)

        # 清理之前卡住的 scrape_log 条目
        db = get_db()
        db.execute("""
            UPDATE scrape_log
            SET status='aborted', finished_at=datetime('now')
            WHERE status='running' AND id < ?
        """, (log_id,))
        db.execute(
            "UPDATE scrape_log SET finished_at=datetime('now'), jobs_found=?, jobs_new=?, status='done' WHERE id=?",
            (len(all_jobs), new_count, log_id)
        )
        db.commit()
        db.close()

        elapsed = time.time() - start_time
        print(f"[scraper] 完成: {len(all_jobs)} jobs ({new_count} new), 耗时 {elapsed:.1f}s, LLM调用 {llm_call_count} 次")
        if errors:
            print(f"[scraper] errors: {errors[:5]}")

        return {
            "total": len(all_jobs),
            "new": new_count,
            "errors": errors,
            "llm_calls": llm_call_count,
            "elapsed_seconds": elapsed
        }

    finally:
        release_scrape_lock()


if __name__ == "__main__":
    init_db()
    result = run_full_scrape()
    print(json.dumps(result, ensure_ascii=False, indent=2))
