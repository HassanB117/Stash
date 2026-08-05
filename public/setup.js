(function () {
  var account = {};
  var folder = '';
  var MIN_PASSWORD_LENGTH = 8;
  var renderProbePromise = null;

  function goTo(n) {
    document.querySelectorAll('.step-panel').forEach(function (p) { p.classList.remove('active'); });
    document.querySelectorAll('.step').forEach(function (s) {
      s.classList.toggle('active', +s.dataset.step <= n);
      s.classList.toggle('current', +s.dataset.step === n);
      if (+s.dataset.step === n) s.setAttribute('aria-current', 'step');
      else s.removeAttribute('aria-current');
    });
    document.getElementById('panel-' + n).classList.add('active');
  }

  function loadRenderCapabilities() {
    if (renderProbePromise) return renderProbePromise;
    var status = document.getElementById('renderProbeStatus');
    var hardwareRadio = document.querySelector('input[name="renderMode"][value="hardware"]');
    var softwareRadio = document.querySelector('input[name="renderMode"][value="software"]');
    var hardwareLabel = document.getElementById('setupHardwareLabel');
    var hardwareDesc = document.getElementById('setupHardwareDesc');
    var softwareDesc = document.getElementById('setupSoftwareDesc');
    var hardwareSelect = document.getElementById('setupHardwareDevice');
    var hardwareWrap = document.getElementById('setupHardwareDeviceWrap');

    status.textContent = 'CHECKING SERVER CAPABILITIES...';
    renderProbePromise = fetch('/api/setup/render-capabilities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupToken: account.setupToken }),
    }).then(async function (res) {
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || 'capability probe failed');
      if (data.error) throw new Error(data.error);

      hardwareSelect.innerHTML = '';
      var autoOption = document.createElement('option');
      autoOption.value = 'auto';
      autoOption.textContent = data.best ? 'Auto (' + data.best.label + ')' : 'Auto';
      hardwareSelect.appendChild(autoOption);
      (data.available || []).forEach(function (target) {
        var option = document.createElement('option');
        option.value = target.id;
        option.textContent = target.label;
        hardwareSelect.appendChild(option);
      });

      var platform = data.platform && data.platform.label ? data.platform.label : 'server';
      var ffmpeg = data.mediaTools && data.mediaTools.ffmpeg;
      var ffprobe = data.mediaTools && data.mediaTools.ffprobe;
      if (!ffmpeg || !ffmpeg.available) {
        softwareRadio.checked = true;
        hardwareRadio.disabled = true;
        hardwareWrap.hidden = true;
        hardwareLabel.textContent = '(unavailable)';
        hardwareDesc.textContent = 'install ffmpeg on the server to enable rendering';
        softwareDesc.textContent = 'setup can continue; rendering needs ffmpeg on the server PATH';
        status.textContent = 'MEDIA TOOLS NOT FOUND ON ' + platform.toUpperCase() + ' — SETUP CAN CONTINUE';
        return;
      }

      softwareDesc.textContent = ffprobe && ffprobe.available
        ? 'available through ffmpeg on ' + platform
        : 'ffmpeg detected; ffprobe is missing, so some metadata will be unavailable';
      if (data.best) {
        hardwareRadio.disabled = false;
        hardwareRadio.checked = data.recommendedMode === 'hardware';
        if (!hardwareRadio.checked) softwareRadio.checked = true;
        hardwareWrap.hidden = false;
        hardwareLabel.textContent = '(' + data.best.label + ')';
        hardwareDesc.textContent = 'recommended and verified with a test encode';
        status.textContent = 'RECOMMENDED: ' + data.best.label.toUpperCase();
      } else {
        softwareRadio.checked = true;
        hardwareRadio.disabled = true;
        hardwareWrap.hidden = true;
        hardwareLabel.textContent = '(unavailable)';
        hardwareDesc.textContent = 'no usable hardware encoder detected';
        status.textContent = 'RECOMMENDED: SOFTWARE ON ' + platform.toUpperCase();
      }
    }).catch(function (err) {
      softwareRadio.checked = true;
      hardwareRadio.disabled = true;
      hardwareWrap.hidden = true;
      hardwareLabel.textContent = '(probe failed)';
      hardwareDesc.textContent = 'capabilities can be checked later from settings';
      status.textContent = 'CAPABILITY CHECK FAILED — SETUP CAN CONTINUE WITH SOFTWARE';
      console.warn(err);
    });
    return renderProbePromise;
  }

  document.getElementById('next-1').addEventListener('click', function () {
    var u   = document.getElementById('username').value.trim();
    var p   = document.getElementById('password').value;
    var c   = document.getElementById('passwordConfirm').value;
    var t   = document.getElementById('setupToken').value.trim();
    var err = document.getElementById('error-1');
    err.textContent = '';
    if (u.length < 2)  { err.textContent = 'username must be at least 2 characters'; return; }
    if (u.length > 32) { err.textContent = 'username must be at most 32 characters'; return; }
    if (p.length < MIN_PASSWORD_LENGTH)  { err.textContent = 'password must be at least ' + MIN_PASSWORD_LENGTH + ' characters'; return; }
    if (p !== c)       { err.textContent = 'passwords do not match'; return; }
    account = { username: u, password: p, setupToken: t };
    goTo(2);
  });

  document.getElementById('back-2').addEventListener('click', function () { goTo(1); });

  document.getElementById('next-2').addEventListener('click', async function () {
    var fp     = document.getElementById('folderPath').value.trim();
    var err    = document.getElementById('error-2');
    var status = document.getElementById('folderStatus');
    err.textContent    = '';
    status.textContent = 'CHECKING PATH...';
    try {
      var check = await fetch('/api/setup/check-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fp, setupToken: account.setupToken }),
      });
      var cd = await check.json();
      if (!cd.ok) { status.textContent = ''; err.textContent = cd.error || 'invalid path'; return; }
      status.textContent = '✓ ' + cd.resolved;
      folder = fp;
      goTo(3);
      loadRenderCapabilities();
    } catch {
      status.textContent = '';
      err.textContent = 'network error';
    }
  });

  document.getElementById('back-3').addEventListener('click', function () { goTo(2); });

  document.getElementById('next-3').addEventListener('click', async function () {
    var err = document.getElementById('error-3');
    err.textContent = '';
    var picked = document.querySelector('input[name="renderMode"]:checked');
    var mode = picked ? picked.value : 'software';
    var hardwareDevice = document.getElementById('setupHardwareDevice').value || 'auto';
    try {
      var res = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: account.username,
          password: account.password,
          setupToken: account.setupToken,
          capturesPath: folder,
          renderMode: mode,
          hardwareDevice: hardwareDevice,
        }),
      });
      var data = await res.json();
      if (res.ok) { goTo(4); }
      else { err.textContent = data.error || 'setup failed'; }
    } catch {
      err.textContent = 'network error';
    }
  });

  document.getElementById('goLogin').addEventListener('click', function () {
    window.location.href = '/login';
  });
})();
