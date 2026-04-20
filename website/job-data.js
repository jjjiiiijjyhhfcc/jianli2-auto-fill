var RESUME_PROFILES = [
  { id: 1, name: '张三 - 前端开发（2025届）', major: '计算机科学与技术', edu: '本科', batch: '2025届',
    skills: ['JavaScript','React','Vue','TypeScript','Node.js'],
    summary: '有 2 段前端实习经历，熟悉主流框架与工程化工具链。' },
  { id: 2, name: '李四 - 产品经理（3年经验）', major: '信息管理', edu: '硕士', batch: '社招',
    skills: ['需求分析','Axure','SQL','数据分析','用户研究'],
    summary: '3 年 B 端产品经验，主导过 2 个 SaaS 产品从 0 到 1 上线。' }
];

var JOB_PATHS = [
  { id: 'major', label: '按专业' },
  { id: 'nolimit', label: '不限专业' },
  { id: 'soe', label: '央国企' },
  { id: 'role', label: '按岗位' },
  { id: 'industry', label: '按行业' }
];

var FILTER_OPTIONS = {
  education: ['可投学历','只看本学历'],
  major: ['你的专业可投','推荐你的专业','明确要求你的专业'],
  city: ['全国','北京','上海','广州','深圳','杭州','成都','武汉','南京'],
  match: ['不限','高匹配'],
  company: ['不限','央国企','大厂','高信用分','科技型']
};

var JOBS = [
  { title: '前端开发工程师', company: '华为技术有限公司', tags: ['央企投资','大型'], credit: 962, match: 91,
    source: '企业官网', city: '深圳', edu: '本科', path: 'major',
    desc: '负责终端云服务前端开发，技术栈 Vue3 + TypeScript，参与性能优化与组件库建设。' },
  { title: '产品经理（数据方向）', company: '字节跳动', tags: ['上市','大型'], credit: 945, match: 87,
    source: 'Boss直聘', city: '北京', edu: '本科', path: 'role',
    desc: '负责数据中台产品规划，推动数据资产管理与指标体系建设，需有 SQL 基础。' },
  { title: '软件开发工程师', company: '中国电子科技集团', tags: ['央企','大型'], credit: 978, match: 85,
    source: '国资委', city: '成都', edu: '本科', path: 'soe',
    desc: '参与军工信息化系统前端模块开发，涉及 GIS 可视化与大屏展示。' },
  { title: 'Java后端开发', company: '蚂蚁集团', tags: ['国企投资','大型'], credit: 938, match: 82,
    source: '企业官网', city: '杭州', edu: '硕士', path: 'major',
    desc: '参与支付核心链路服务端开发，要求熟悉 Spring Cloud 与分布式事务。' },
  { title: '管培生（技术方向）', company: '比亚迪股份有限公司', tags: ['上市','大型'], credit: 920, match: 78,
    source: '高校就业办', city: '深圳', edu: '本科', path: 'nolimit',
    desc: '轮岗制管培项目，覆盖研发、制造、品质三大板块，不限专业。' },
  { title: '数据分析师', company: '国家电网有限公司', tags: ['央企','大型'], credit: 990, match: 76,
    source: '国资委', city: '北京', edu: '硕士', path: 'soe',
    desc: '负责电力大数据分析与可视化，参与智能电网决策支持系统建设。' },
  { title: '测试开发工程师', company: '腾讯科技', tags: ['上市','大型'], credit: 955, match: 80,
    source: '企业官网', city: '深圳', edu: '本科', path: 'role',
    desc: '负责微信支付自动化测试框架开发，推进 CI/CD 流水线质量门禁。' },
  { title: '运营专员', company: '中国移动通信集团', tags: ['央企','大型'], credit: 985, match: 72,
    source: '国聘', city: '上海', edu: '本科', path: 'industry',
    desc: '负责数字化产品线上运营策划与数据复盘，需有基础数据分析能力。' }
];
