"""
自动填简历官网 - 后端 API 服务
提供岗位数据查询、简历分析、定时抓取等功能
"""
import os
import sys
import json
import sqlite3
import datetime
import threading
import time

from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from apscheduler.schedulers.background import BackgroundScheduler

# 将当前目录加入 path
sys.path.insert(0, os.path.dirname(__file__))
from scraper import (
    init_db, get_db, run_full_scrape,
    analyze_resume_with_llm, upsert_jobs, DB_PATH,
    get_scrape_lock_status, mark_stale_jobs
)

app = Flask(__name__, static_folder=os.path.join(os.path.dirname(__file__), ".."))
CORS(app)

# ── 限流配置 ──────────────────────────────────────────────────────────
rate_limit_store = {}  # 简单内存限流存储
RATE_LIMIT_WINDOW = 60  # 时间窗口（秒）
RATE_LIMIT_MAX = 10    # 时间窗口内最大请求数

def check_rate_limit(key, max_requests=RATE_LIMIT_MAX):
    """简单限流检查"""
    now = time.time()
    if key not in rate_limit_store:
        rate_limit_store[key] = []
    # 清理过期记录
    rate_limit_store[key] = [t for t in rate_limit_store[key] if now - t < RATE_LIMIT_WINDOW]
    if len(rate_limit_store[key]) >= max_requests:
        return False
    rate_limit_store[key].append(now)
    return True

# ── 前端静态文件 ─────────────────────────────────────────────────────
@app.route("/")
def serve_index():
    return send_from_directory(app.static_folder, "index.html")

@app.route("/job-ai.html")
def serve_job_ai():
    return send_from_directory(app.static_folder, "job-ai.html")

@app.route("/styles.css")
def serve_css():
    return send_from_directory(app.static_folder, "styles.css")

@app.route("/job-app.js")
def serve_job_app():
    return send_from_directory(app.static_folder, "job-app.js")

@app.route("/job-data.js")
def serve_job_data():
    return send_from_directory(app.static_folder, "job-data.js")

@app.route("/<path:filename>")
def serve_static(filename):
    return send_from_directory(app.static_folder, filename)


# ── API: 岗位列表 ────────────────────────────────────────────────────
@app.route("/api/jobs", methods=["GET"])
def api_jobs():
    db = get_db()
    query = "SELECT * FROM jobs WHERE 1=1"
    params = []

    # 筛选参数
    city = request.args.get("city", "").strip()
    if city and city != "全国":
        query += " AND city=?"
        params.append(city)

    edu = request.args.get("edu", "").strip()
    if edu and edu != "不限":
        query += " AND edu=?"
        params.append(edu)

    path = request.args.get("path", "").strip()
    if path:
        query += " AND path=?"
        params.append(path)

    keyword = request.args.get("keyword", "").strip()
    if keyword:
        query += " AND (title LIKE ? OR company LIKE ? OR `desc` LIKE ?)"
        kw = f"%{keyword}%"
        params.extend([kw, kw, kw])

    match_min = request.args.get("match_min", type=int)
    if match_min:
        query += " AND match_score >= ?"
        params.append(match_min)

    company_type = request.args.get("company_type", "").strip()
    if company_type:
        if company_type == "央国企":
            query += " AND (tags LIKE '%央企%' OR tags LIKE '%国企%')"
        elif company_type == "大厂":
            query += " AND tags LIKE '%上市%'"
        elif company_type == "高信用分":
            query += " AND credit >= 950"
        elif company_type == "科技型":
            query += " AND (tags LIKE '%科技%' OR tags LIKE '%互联网%')"

    # 排序
    sort = request.args.get("sort", "match_score")
    if sort == "credit":
        query += " ORDER BY credit DESC, match_score DESC"
    elif sort == "time":
        query += " ORDER BY updated_at DESC, match_score DESC"
    else:
        query += " ORDER BY match_score DESC, credit DESC"

    # 分页
    page = max(1, request.args.get("page", 1, type=int))
    per_page = min(50, max(1, request.args.get("per_page", 20, type=int)))
    offset = (page - 1) * per_page

    # 总数
    count_query = query.replace("SELECT *", "SELECT COUNT(*)")
    total = db.execute(count_query, params).fetchone()[0]

    query += " LIMIT ? OFFSET ?"
    params.extend([per_page, offset])

    rows = db.execute(query, params).fetchall()
    jobs = []
    for r in rows:
        tags = r["tags"]
        if isinstance(tags, str):
            try:
                tags = json.loads(tags)
            except json.JSONDecodeError:
                tags = []
        jobs.append({
            "id": r["id"],
            "title": r["title"],
            "company": r["company"],
            "tags": tags,
            "credit": r["credit"],
            "match": r["match_score"],
            "source": r["source"],
            "city": r["city"],
            "edu": r["edu"],
            "salary": r["salary"],
            "path": r["path"],
            "desc": r["desc"],
            "url": r["url"],
            "apply_url": r["apply_url"] or r["url"] or "",
            "updated_at": r["updated_at"],
        })
    db.close()

    return jsonify({
        "ok": True,
        "total": total,
        "page": page,
        "per_page": per_page,
        "pages": (total + per_page - 1) // per_page,
        "jobs": jobs,
    })


# ── API: 统计数据 ────────────────────────────────────────────────────
@app.route("/api/stats", methods=["GET"])
def api_stats():
    db = get_db()

    total_jobs = db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0]
    high_match = db.execute("SELECT COUNT(*) FROM jobs WHERE match_score >= 80").fetchone()[0]
    quality = db.execute("SELECT COUNT(*) FROM jobs WHERE credit >= 950").fetchone()[0]

    cities = [dict(r) for r in db.execute(
        "SELECT city, COUNT(*) as cnt FROM jobs GROUP BY city ORDER BY cnt DESC LIMIT 20"
    ).fetchall()]

    paths = [dict(r) for r in db.execute(
        "SELECT path, COUNT(*) as cnt FROM jobs GROUP BY path ORDER BY cnt DESC"
    ).fetchall()]

    last_scrape = db.execute(
        "SELECT * FROM scrape_log ORDER BY id DESC LIMIT 1"
    ).fetchone()

    recent_scrapes = [dict(r) for r in db.execute(
        "SELECT * FROM scrape_log ORDER BY id DESC LIMIT 10"
    ).fetchall()]

    db.close()

    return jsonify({
        "ok": True,
        "total_jobs": total_jobs,
        "high_match_jobs": high_match,
        "quality_jobs": quality,
        "city_distribution": cities,
        "path_distribution": paths,
        "last_scrape": dict(last_scrape) if last_scrape else None,
        "recent_scrapes": recent_scrapes,
    })


# ── API: 筛选选项 ────────────────────────────────────────────────────
@app.route("/api/filters", methods=["GET"])
def api_filters():
    db = get_db()
    cities = [r[0] for r in db.execute(
        "SELECT DISTINCT city FROM jobs WHERE city != '' ORDER BY city"
    ).fetchall()]
    edus = [r[0] for r in db.execute(
        "SELECT DISTINCT edu FROM jobs WHERE edu != '' ORDER BY edu"
    ).fetchall()]
    db.close()

    return jsonify({
        "ok": True,
        "cities": cities,
        "educations": edus,
        "company_types": ["不限", "央国企", "大厂", "高信用分", "科技型"],
        "match_options": ["不限", "高匹配"],
        "paths": [
            {"id": "major", "label": "按专业"},
            {"id": "nolimit", "label": "不限专业"},
            {"id": "soe", "label": "央国企"},
            {"id": "role", "label": "按岗位"},
            {"id": "industry", "label": "按行业"},
        ],
    })


# ── API: 简历分析 ────────────────────────────────────────────────────
@app.route("/api/analyze-resume", methods=["POST"])
def api_analyze_resume():
    # 限流：每个IP每分钟最多10次
    client_ip = request.remote_addr or "unknown"
    if not check_rate_limit(f"analyze:{client_ip}", max_requests=10):
        return jsonify({"ok": False, "error": "请求过于频繁，请稍后再试"}), 429

    data = request.get_json(silent=True) or {}
    resume_text = data.get("resume_text", "").strip()
    if not resume_text:
        return jsonify({"ok": False, "error": "请提供简历内容"}), 400

    result = analyze_resume_with_llm(resume_text)
    if result is None:
        return jsonify({"ok": False, "error": "AI 分析失败，请稍后重试"}), 500

    return jsonify({"ok": True, "profile": result})


# ── API: 抓取状态查询 ───────────────────────────────────────────────
@app.route("/api/scrape/status", methods=["GET"])
def api_scrape_status():
    """获取当前抓取任务状态和锁状态"""
    lock_status = get_scrape_lock_status()

    db = get_db()
    recent = [dict(r) for r in db.execute(
        "SELECT * FROM scrape_log ORDER BY id DESC LIMIT 5"
    ).fetchall()]
    db.close()

    return jsonify({
        "ok": True,
        "lock": lock_status,
        "recent_scrape_logs": recent,
    })


# ── API: 手动触发抓取 ───────────────────────────────────────────────
@app.route("/api/scrape", methods=["POST"])
def api_scrape():
    # 限流：每IP每分钟最多1次
    client_ip = request.remote_addr or "unknown"
    if not check_rate_limit(f"scrape:{client_ip}", max_requests=1):
        return jsonify({"ok": False, "error": "抓取请求过于频繁，请稍后再试"}), 429

    # 在后台线程中执行，避免阻塞请求
    def _run():
        try:
            run_full_scrape()
        except Exception as e:
            print(f"[api] scrape error: {e}")

    t = threading.Thread(target=_run, daemon=True)
    t.start()
    return jsonify({"ok": True, "message": "抓取任务已在后台启动"})


# ── API: 搜索岗位（通过搜索引擎实时搜索） ───────────────────────────
@app.route("/api/search", methods=["POST"])
def api_search():
    data = request.get_json(silent=True) or {}
    keyword = data.get("keyword", "").strip()
    if not keyword:
        return jsonify({"ok": False, "error": "请提供搜索关键词"}), 400

    from scraper import baidu_search, extract_jobs_with_llm
    results = baidu_search(f"{keyword} 招聘 2025", num=10)
    if not results:
        return jsonify({"ok": True, "jobs": []})

    jobs = extract_jobs_with_llm(results)
    # 顺便入库
    if jobs:
        upsert_jobs(jobs)

    return jsonify({"ok": True, "jobs": jobs})


# ── API: 清理过期岗位 ───────────────────────────────────────────────
@app.route("/api/clean-stale", methods=["POST"])
def api_clean_stale():
    """标记长期未更新的岗位为过期"""
    days = request.args.get("days", 7, type=int)
    stale_count = mark_stale_jobs(days=days)
    return jsonify({"ok": True, "marked_stale": stale_count})


# ── 定时任务：每 6 小时抓取一次 + 每天清理过期岗位 ─────────────────
scheduler = BackgroundScheduler(daemon=True)

# 抓取任务
scheduler.add_job(
    func=lambda: run_full_scrape(),
    trigger="interval",
    hours=6,
    id="job_scrape",
    name="每6小时抓取招聘岗位",
    replace_existing=True,
)

# 清理过期岗位（每天凌晨执行）
scheduler.add_job(
    func=lambda: mark_stale_jobs(days=7),
    trigger="cron",
    hour=3,
    minute=0,
    id="job_clean_stale",
    name="每天凌晨清理过期岗位",
    replace_existing=True,
)


# ── 启动 ─────────────────────────────────────────────────────────────
if __name__ == "__main__":
    init_db()
    scheduler.start()
    print("[server] scheduler started: 每6小时自动抓取")
    print("[server] running on http://localhost:5001")
    app.run(host="0.0.0.0", port=5001, debug=False)
