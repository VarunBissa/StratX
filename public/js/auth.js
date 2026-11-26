document.addEventListener('DOMContentLoaded', () => {
  // If already logged in, redirect straight to terminal
  if (window.StratXAuth && window.StratXAuth.getToken()) {
    window.location.replace('/');
    return;
  }

  // Theme init
  const savedTheme = localStorage.getItem('stratx_theme') || 'light';
  if (savedTheme === 'dark') document.body.classList.add('dark-theme');

  document.getElementById('btnAuthTheme')?.addEventListener('click', () => {
    const isDark = document.body.classList.toggle('dark-theme');
    localStorage.setItem('stratx_theme', isDark ? 'dark' : 'light');
  });

  // Password visibility toggles
  document.querySelectorAll('.pw-toggle').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.target);
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });
  });

  const alertBox = document.getElementById('authAlert');
  const showAlert = (msg, type = 'error') => {
    alertBox.textContent = msg;
    alertBox.className = `auth-alert ${type}`;
  };
  const clearAlert = () => {
    alertBox.textContent = '';
    alertBox.className = 'auth-alert hidden';
  };

  const tabs = document.querySelectorAll('.auth-tab');
  const loginForm = document.getElementById('loginForm');
  const registerForm = document.getElementById('registerForm');
  const forgotForm = document.getElementById('forgotForm');

  const switchView = (view) => {
    clearAlert();
    loginForm.classList.toggle('hidden', view !== 'login');
    registerForm.classList.toggle('hidden', view !== 'register');
    forgotForm.classList.toggle('hidden', view !== 'forgot');
    tabs.forEach(t => t.classList.toggle('active', t.dataset.view === view));
  };

  tabs.forEach(t => t.addEventListener('click', () => switchView(t.dataset.view)));
  document.getElementById('btnGoForgot')?.addEventListener('click', () => switchView('forgot'));
  document.getElementById('btnBackToLogin')?.addEventListener('click', () => switchView('login'));
  document.getElementById('btnBackToLogin1')?.addEventListener('click', () => switchView('login'));

  // -------------------------------------------------------------
  // 1. Login
  // -------------------------------------------------------------
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const btn = document.getElementById('btnLoginSubmit');
    const username = document.getElementById('loginUsername').value.trim();
    const password = document.getElementById('loginPassword').value;
    const rememberMe = document.getElementById('loginRememberMe').checked;

    btn.disabled = true;
    btn.textContent = 'Signing in...';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, rememberMe })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Login failed');

      window.StratXAuth.saveSession(data.token, data.user, rememberMe);
      window.location.replace('/');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Sign In';
    }
  });

  // -------------------------------------------------------------
  // 2. Register + Email OTP
  // -------------------------------------------------------------
  const regStep1 = document.getElementById('registerStep1');
  const regStep2 = document.getElementById('registerStep2');
  let pendingRegPayload = null;

  const sendRegOtp = async () => {
    clearAlert();
    const payload = {
      firstName: document.getElementById('regFirstName').value.trim(),
      lastName: document.getElementById('regLastName').value.trim(),
      username: document.getElementById('regUsername').value.trim(),
      email: document.getElementById('regEmail').value.trim(),
      password: document.getElementById('regPassword').value,
      confirmPassword: document.getElementById('regConfirmPassword').value
    };

    if (!payload.firstName || !payload.lastName || !payload.username || !payload.email || !payload.password) {
      showAlert('Please fill in all required fields.', 'error');
      return;
    }
    if (payload.password !== payload.confirmPassword) {
      showAlert('Passwords do not match.', 'error');
      return;
    }

    const btn = document.getElementById('btnRegSendOtp');
    btn.disabled = true;
    btn.textContent = 'Sending OTP...';
    try {
      const res = await fetch('/api/auth/register/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to send OTP');

      pendingRegPayload = payload;
      document.getElementById('regOtpTargetEmail').textContent = data.email;
      regStep1.classList.add('hidden');
      regStep2.classList.remove('hidden');
      showAlert(data.message, 'success');
      document.getElementById('regOtpInput').focus();
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Email OTP';
    }
  };

  document.getElementById('btnRegSendOtp')?.addEventListener('click', sendRegOtp);
  document.getElementById('btnRegResendOtp')?.addEventListener('click', sendRegOtp);
  document.getElementById('btnRegBack')?.addEventListener('click', () => {
    clearAlert();
    regStep2.classList.add('hidden');
    regStep1.classList.remove('hidden');
  });

  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!pendingRegPayload) return;
    clearAlert();
    const btn = document.getElementById('btnRegVerifyOtp');
    const otp = document.getElementById('regOtpInput').value.trim();

    btn.disabled = true;
    btn.textContent = 'Verifying...';
    try {
      const res = await fetch('/api/auth/register/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: pendingRegPayload.email, otp })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'OTP verification failed');

      window.StratXAuth.saveSession(data.token, data.user, true);
      window.location.replace('/');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Verify OTP & Create Account';
    }
  });

  // -------------------------------------------------------------
  // 3. Forgot Password + Email OTP
  // -------------------------------------------------------------
  const forgotStep1 = document.getElementById('forgotStep1');
  const forgotStep2 = document.getElementById('forgotStep2');
  const forgotFooter1 = document.getElementById('forgotFooter1');
  let resetEmail = '';

  const sendForgotOtp = async () => {
    clearAlert();
    const email = document.getElementById('forgotEmail').value.trim();
    if (!email) {
      showAlert('Please enter your registered email.', 'error');
      return;
    }

    const btn = document.getElementById('btnForgotSendOtp');
    btn.disabled = true;
    btn.textContent = 'Checking & Sending OTP...';
    try {
      const res = await fetch('/api/auth/forgot-password/request-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not send reset OTP');

      resetEmail = data.email;
      document.getElementById('forgotOtpTargetEmail').textContent = resetEmail;
      forgotStep1.classList.add('hidden');
      forgotFooter1.classList.add('hidden');
      forgotStep2.classList.remove('hidden');
      showAlert(data.message, 'success');
      document.getElementById('forgotOtpInput').focus();
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Send Reset OTP';
    }
  };

  document.getElementById('btnForgotSendOtp')?.addEventListener('click', sendForgotOtp);
  document.getElementById('btnForgotResendOtp')?.addEventListener('click', sendForgotOtp);

  forgotForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearAlert();
    const btn = document.getElementById('btnForgotReset');
    const otp = document.getElementById('forgotOtpInput').value.trim();
    const newPassword = document.getElementById('forgotNewPassword').value;
    const confirmPassword = document.getElementById('forgotConfirmPassword').value;

    btn.disabled = true;
    btn.textContent = 'Resetting Password...';
    try {
      const res = await fetch('/api/auth/forgot-password/verify-reset', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: resetEmail, otp, newPassword, confirmPassword })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Password reset failed');

      forgotStep2.classList.add('hidden');
      forgotStep1.classList.remove('hidden');
      forgotFooter1.classList.remove('hidden');
      switchView('login');
      showAlert(data.message, 'success');
    } catch (err) {
      showAlert(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Verify OTP & Reset Password';
    }
  });
});
