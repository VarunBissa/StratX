(function () {
  const TOKEN_KEY = 'stratx_token';
  const USER_KEY = 'stratx_user';

  function getToken() {
    return localStorage.getItem(TOKEN_KEY) || sessionStorage.getItem(TOKEN_KEY) || '';
  }

  function getUser() {
    const raw = localStorage.getItem(USER_KEY) || sessionStorage.getItem(USER_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  function saveSession(token, user, rememberMe) {
    clearSession();
    const store = rememberMe ? localStorage : sessionStorage;
    store.setItem(TOKEN_KEY, token);
    if (user) {
      store.setItem(USER_KEY, JSON.stringify(user));
    }
  }

  function clearSession() {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  function logout() {
    clearSession();
    window.location.replace('/login.html');
  }

  async function authFetch(url, options = {}) {
    const token = getToken();
    if (!token) {
      logout();
      throw new Error('Not authenticated');
    }

    const headers = new Headers(options.headers || {});
    if (!headers.has('Authorization')) {
      headers.set('Authorization', `Bearer ${token}`);
    }

    const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 20000;
    const controller = !options.signal ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

    let res;
    try {
      res = await fetch(url, {
        ...options,
        headers,
        signal: options.signal || controller.signal
      });
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('Request timed out. Please check your connection.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (res.status === 401) {
      logout();
      throw new Error('Session expired');
    }
    return res;
  }

  async function safeJson(res) {
    const text = await res.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { error: res.ok ? 'Invalid server response' : `Server error (${res.status})` };
    }
  }

  // Protect main terminal page immediately before app scripts initialize
  const isAuthPage = window.location.pathname.endsWith('/login.html');
  if (!isAuthPage && !getToken()) {
    window.location.replace('/login.html');
  }

  window.StratXAuth = {
    getToken,
    getUser,
    saveSession,
    clearSession,
    logout,
    authFetch,
    safeJson
  };
})();
