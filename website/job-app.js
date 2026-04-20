(function () {
  var state = { profileIdx: 0, path: 'major', keyword: '', strict: false };

  function init() {
    renderProfiles();
    renderPaths();
    renderFilters();
    bindEvents();
    selectProfile(0);
  }

  function renderProfiles() {
    var sel = document.getElementById('resume-select');
    RESUME_PROFILES.forEach(function (p, i) {
      var opt = document.createElement('option');
      opt.value = i; opt.textContent = p.name;
      sel.appendChild(opt);
    });
  }

  function selectProfile(idx) {
    state.profileIdx = idx;
    var profile = RESUME_PROFILES[idx];
    var box = document.getElementById('resume-summary');
    box.innerHTML =
      '<div><strong>专业：</strong>' + profile.major + '</div>' +
      '<div><strong>学历：</strong>' + profile.edu + '</div>' +
      '<div><strong>批次：</strong>' + profile.batch + '</div>' +
      '<div><strong>技能：</strong>' + profile.skills.join('、') + '</div>' +
      '<div>' + profile.summary + '</div>';
    renderJobs();
  }

  function renderPaths() {
    var container = document.getElementById('path-options');
    JOB_PATHS.forEach(function (path) {
      var pill = document.createElement('span');
      pill.className = 'pill' + (path.id === state.path ? ' active' : '');
      pill.textContent = path.label;
      pill.dataset.id = path.id;
      pill.addEventListener('click', function () {
        state.path = path.id;
        container.querySelectorAll('.pill').forEach(function (el) { el.classList.remove('active'); });
        pill.classList.add('active');
        renderJobs();
      });
      container.appendChild(pill);
    });
  }

  function renderFilters() {
    populateSelect('education-filter', FILTER_OPTIONS.education);
    populateSelect('major-filter', FILTER_OPTIONS.major);
    populateSelect('city-filter', FILTER_OPTIONS.city);
    populateSelect('match-filter', FILTER_OPTIONS.match);
    populateSelect('company-filter', FILTER_OPTIONS.company);
  }

  function populateSelect(id, options) {
    var sel = document.getElementById(id);
    options.forEach(function (opt) {
      var el = document.createElement('option');
      el.value = opt; el.textContent = opt;
      sel.appendChild(el);
    });
  }

  function bindEvents() {
    document.getElementById('resume-select').addEventListener('change', function (e) {
      selectProfile(+e.target.value);
    });
    document.getElementById('keyword-input').addEventListener('input', function (e) {
      state.keyword = e.target.value.trim().toLowerCase();
      renderJobs();
    });
    document.getElementById('strict-toggle').addEventListener('change', function (e) {
      state.strict = e.target.checked;
      renderJobs();
    });
    ['education-filter', 'major-filter', 'city-filter', 'match-filter', 'company-filter'].forEach(function (id) {
      document.getElementById(id).addEventListener('change', function () { renderJobs(); });
    });
  }

  function getFilteredJobs() {
    var city = document.getElementById('city-filter').value;
    var matchPref = document.getElementById('match-filter').value;
    var companyPref = document.getElementById('company-filter').value;

    return JOBS.filter(function (job) {
      if (state.strict && state.path !== 'major' && job.path !== state.path) return false;
      if (state.keyword) {
        var hay = (job.title + job.company + job.desc).toLowerCase();
        if (hay.indexOf(state.keyword) === -1) return false;
      }
      if (city !== '全国' && job.city !== city) return false;
      if (matchPref === '高匹配' && job.match < 80) return false;
      if (companyPref === '央国企' && !job.tags.some(function (t) { return t.indexOf('央') > -1 || t.indexOf('国企') > -1; })) return false;
      return true;
    }).sort(function (a, b) { return b.match - a.match; });
  }

  function renderJobs() {
    var jobs = getFilteredJobs();
    document.getElementById('job-count').textContent = jobs.length;
    document.getElementById('high-match-count').textContent = jobs.filter(function (j) { return j.match >= 80; }).length;
    document.getElementById('quality-count').textContent = jobs.filter(function (j) { return j.credit >= 950; }).length;

    var list = document.getElementById('job-list');
    if (!jobs.length) {
      list.innerHTML = '<div class="empty-state">暂无匹配岗位，请调整偏好或切换求职路径。</div>';
      return;
    }

    list.innerHTML = jobs.map(function (job) {
      return '<div class="job-card">' +
        '<div class="job-top">' +
          '<div><h3>' + job.title + '</h3><span class="job-company">' + job.company + '</span></div>' +
          '<div class="score"><strong>' + job.match + '%</strong><span>人岗匹配度</span></div>' +
        '</div>' +
        '<div class="tag-row">' + job.tags.map(function (t) { return '<span class="tag">' + t + '</span>'; }).join('') + '</div>' +
        '<div class="meta-row">' +
          '<span class="meta">' + job.source + '</span>' +
          '<span class="meta">' + job.city + '</span>' +
          '<span class="meta">' + job.edu + '及以上</span>' +
          '<span class="meta">信用分 ' + job.credit + '</span>' +
        '</div>' +
        '<p>' + job.desc + '</p>' +
        '<div class="job-actions"><a class="job-link" href="#">前往投递 →</a></div>' +
      '</div>';
    }).join('');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
