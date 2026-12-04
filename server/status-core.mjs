/**
 * Runtime-agnostic status aggregation.
 * Works on Node 18+ and edge runtimes that expose fetch / AbortController.
 */

const API = 'https://api.github.com';
const UA = 'hab1na-status/1.0';

function timeout(ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
}

function shortError(error) {
  if (!error) return 'unknown';
  if (error.name === 'AbortError') return 'timeout';
  if (error.status) return 'HTTP ' + error.status;
  return 'unreachable';
}

async function fetchJSON(url, { token = '', timeoutMs = 4500, fetchImpl = fetch } = {}) {
  const t = timeout(timeoutMs);
  try {
    const response = await fetchImpl(url, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': UA,
        'x-github-api-version': '2022-11-28',
        ...(token ? { authorization: 'Bearer ' + token } : {})
      },
      signal: t.signal
    });
    if (!response.ok) {
      const error = new Error('HTTP ' + response.status);
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    t.clear();
  }
}

async function probe(url, name, timeoutMs, fetchImpl) {
  const started = Date.now();
  const t = timeout(timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'user-agent': UA },
      signal: t.signal
    });
    if (response.body && typeof response.body.cancel === 'function') {
      try { await response.body.cancel(); } catch (error) { /* body already closed */ }
    }
    return { name, url, ok: response.ok, status: response.status, ms: Date.now() - started };
  } catch (error) {
    return {
      name,
      url,
      ok: false,
      status: 0,
      ms: Date.now() - started,
      error: error.name === 'AbortError' ? 'timeout' : 'unreachable'
    };
  } finally {
    t.clear();
  }
}

function summarizeEvents(events) {
  let latestCommit = null;
  let latestRelease = null;

  for (const event of events || []) {
    if (!latestCommit && event.type === 'PushEvent') {
      const payload = event.payload || {};
      const commit = (payload.commits || [])[0];
      latestCommit = {
        repo: event.repo && event.repo.name,
        sha: payload.head || (commit && commit.sha) || null,
        message: commit && commit.message ? commit.message.split('\n')[0] : '',
        at: event.created_at,
        url: event.repo ? 'https://github.com/' + event.repo.name : null
      };
    }

    if (!latestRelease && event.type === 'ReleaseEvent') {
      const release = (event.payload && event.payload.release) || {};
      latestRelease = {
        repo: event.repo && event.repo.name,
        tag: release.tag_name || null,
        name: release.name || null,
        at: event.created_at,
        url: release.html_url || null
      };
    }

    if (latestCommit && latestRelease) break;
  }

  return { latestCommit, latestRelease };
}

async function readLatestSiteCommit(repo, token, timeoutMs, fetchImpl) {
  try {
    const commits = await fetchJSON(`${API}/repos/${repo}/commits?per_page=1`, { token, timeoutMs, fetchImpl });
    const first = Array.isArray(commits) ? commits[0] : null;
    if (!first) return null;
    return {
      sha: first.sha || null,
      message: first.commit && first.commit.message ? first.commit.message.split('\n')[0] : '',
      at: first.commit && first.commit.author ? first.commit.author.date : null,
      url: first.html_url || null
    };
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

async function readPagesBuild(repo, token, timeoutMs, fetchImpl) {
  if (!token) return null;
  try {
    const build = await fetchJSON(`${API}/repos/${repo}/pages/builds/latest`, { token, timeoutMs, fetchImpl });
    return {
      status: build.status || null,
      commit: build.commit || null,
      updatedAt: build.updated_at || null,
      url: build.url || null
    };
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

export async function buildStatus(options = {}) {
  const {
    user = 'Hab1nA',
    pagesRepo = 'Hab1nA/Hab1nA.github.io',
    token = '',
    pagesToken = token,
    probes = [],
    usage = null,
    timeoutMs = 4500,
    fetchImpl = fetch
  } = options;

  const errors = [];
  const eventsURL = `${API}/users/${encodeURIComponent(user)}/events/public?per_page=100`;

  const [eventsResult, pagesResult, probesResult] = await Promise.allSettled([
    fetchJSON(eventsURL, { token, timeoutMs, fetchImpl }),
    readPagesBuild(pagesRepo, pagesToken, timeoutMs, fetchImpl),
    Promise.all(probes.map((entry) => probe(entry.url, entry.name, timeoutMs, fetchImpl)))
  ]);

  let github = null;
  if (eventsResult.status === 'fulfilled') {
    github = summarizeEvents(eventsResult.value);
  } else {
    errors.push('github:' + shortError(eventsResult.reason));
  }

  let pages = null;
  if (pagesResult.status === 'fulfilled') {
    pages = pagesResult.value;
  } else {
    errors.push('pages:' + shortError(pagesResult.reason));
  }

  let siteCommit = null;
  if (!pages) {
    try {
      siteCommit = await readLatestSiteCommit(pagesRepo, token, timeoutMs, fetchImpl);
    } catch (error) {
      errors.push('site:' + shortError(error));
    }
  }

  const probeList = probesResult.status === 'fulfilled' ? probesResult.value : [];
  if (probesResult.status === 'rejected') errors.push('probes:' + shortError(probesResult.reason));

  return {
    ok: Boolean(github || pages || siteCommit || probeList.some((entry) => entry.ok)),
    generatedAt: new Date().toISOString(),
    source: 'hab1na-status',
    github,
    site: { pages, commit: siteCommit },
    probes: probeList,
    usage,
    errors
  };
}