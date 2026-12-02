(function () {
  const nativeFetch = window.fetch.bind(window);
  let csrfToken = null;
  let csrfPromise = null;

  async function initCsrf() {
    if (csrfToken) return csrfToken;
    if (!csrfPromise) {
      csrfPromise = nativeFetch('/api/csrf', { credentials: 'same-origin' })
        .then(async (res) => {
          if (!res.ok) throw new Error('csrf unavailable');
          const data = await res.json();
          csrfToken = data.csrfToken || null;
          return csrfToken;
        })
        .catch(() => null)
        .finally(() => {
          csrfPromise = null;
        });
    }
    return csrfPromise;
  }

  async function csrfFetch(input, init) {
    const options = init ? { ...init } : {};
    const method = String(options.method || (input && input.method) || 'GET').toUpperCase();
    if (method !== 'GET') {
      const token = await initCsrf();
      const headers = new Headers(options.headers || (input instanceof Request ? input.headers : undefined));
      if (token) headers.set('X-CSRF-Token', token);
      options.headers = headers;
      options.credentials = options.credentials || 'same-origin';
    }
    return nativeFetch(input, options);
  }

  window.initCsrf = initCsrf;
  window.csrfFetch = csrfFetch;
  window.fetch = csrfFetch;

  function spriteIcon(name) {
    return '<svg class="ui-icon" aria-hidden="true"><use href="/assets/library-icons.svg#' + name + '"></use></svg>';
  }

  window.buildJpegXrViewer = function (name, url) {
    const viewer = document.createElement('div');
    viewer.className = 'jpeg-xr-viewer';
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'bui-btn bui-btn-secondary bui-btn-sm';
    retry.innerHTML = '<svg class="bui-icon bui-icon-sm" aria-hidden="true"><use href="/assets/library-icons.svg#RotateCw"></use></svg><span class="bui-btn-label">Try again</span>';
    viewer.append(message, retry);

    function load() {
      message.hidden = false;
      message.textContent = 'Loading JPEG XR preview…';
      retry.hidden = true;
      const image = document.createElement('img');
      image.alt = name + ' · SDR preview';
      image.addEventListener('load', () => {
        message.hidden = true;
        viewer.appendChild(image);
      }, { once: true });
      image.addEventListener('error', async () => {
        let state;
        try {
          const response = await fetch(url, { cache: 'no-store' });
          if (response.headers.get('Content-Type')?.startsWith('application/json')) state = (await response.json()).state;
          else await response.body?.cancel();
        } catch {}
        message.textContent = state === 'pending' ? 'The JPEG XR preview is waiting for background rendering.' :
          state === 'missing' ? 'This capture is unavailable.' :
          'A compatible JPEG XR preview is unavailable. Download the original to open it in a compatible viewer.';
        retry.hidden = state === 'missing';
      }, { once: true });
      image.src = url;
    }

    retry.addEventListener('click', load);
    load();
    return viewer;
  };

  // Populate any [data-app-version] elements from /api/version so the UI
  // stays in lockstep with package.json without per-page hardcoded strings.
  function applyAppVersion() {
    const slots = document.querySelectorAll('[data-app-version]');
    if (!slots.length) return;
    nativeFetch('/api/version', { credentials: 'same-origin' })
      .then((res) => res.ok ? res.json() : null)
      .then((data) => {
        if (!data || !data.version) return;
        slots.forEach((el) => { el.textContent = 'v' + data.version; });
      })
      .catch(() => {});
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyAppVersion);
  } else {
    applyAppVersion();
  }

  // ── Upgraded Custom Video Player ──────────────────────────────────────
  window.buildVideoPlayer = function (src) {
    var wrap = document.createElement('div');
    wrap.className = 'vplayer';

    var vid = document.createElement('video');
    vid.className = 'vplayer-video';
    vid.src = src;
    vid.preload = 'auto';
    vid.playsInline = true;

    var pulse = document.createElement('div');
    pulse.className = 'vplayer-pulse';
    var pulseBtn = document.createElement('button');
    pulseBtn.type = 'button';
    pulseBtn.className = 'vplayer-pulse-btn';
    pulseBtn.setAttribute('aria-label', 'Play video');
    pulseBtn.innerHTML = spriteIcon('Play');
    pulse.appendChild(pulseBtn);

    var bar = document.createElement('div');
    bar.className = 'vplayer-bar';

    var btnPlay = document.createElement('button');
    btnPlay.className = 'vplayer-btn';
    btnPlay.type = 'button';
    btnPlay.setAttribute('aria-label', 'Play video');
    btnPlay.innerHTML = spriteIcon('Play');

    var timeEl = document.createElement('span');
    timeEl.className = 'vplayer-time';
    timeEl.textContent = '0:00 / 0:00';

    var seekWrap = document.createElement('div');
    seekWrap.className = 'vplayer-seek';
    seekWrap.setAttribute('role', 'slider');
    seekWrap.setAttribute('tabindex', '0');
    seekWrap.setAttribute('aria-label', 'Seek video');
    seekWrap.setAttribute('aria-valuemin', '0');
    seekWrap.setAttribute('aria-valuemax', '100');
    seekWrap.setAttribute('aria-valuenow', '0');
    seekWrap.setAttribute('aria-valuetext', '0:00 of 0:00');

    var seekTrack = document.createElement('div');
    seekTrack.className = 'vplayer-seek-track';
    var seekBuf = document.createElement('div');
    seekBuf.className = 'vplayer-seek-buf';
    var seekFill = document.createElement('div');
    seekFill.className = 'vplayer-seek-fill';
    var seekThumb = document.createElement('span');
    seekThumb.className = 'vplayer-seek-thumb';
    seekThumb.setAttribute('aria-hidden', 'true');
    seekFill.appendChild(seekThumb);
    seekTrack.appendChild(seekBuf);
    seekTrack.appendChild(seekFill);
    seekWrap.appendChild(seekTrack);

    var volGroup = document.createElement('div');
    volGroup.className = 'vplayer-volume-group';

    var btnMute = document.createElement('button');
    btnMute.className = 'vplayer-btn';
    btnMute.type = 'button';
    btnMute.setAttribute('aria-label', 'Mute video');
    btnMute.innerHTML = spriteIcon('Volume2');

    var volSlider = document.createElement('input');
    volSlider.className = 'vplayer-vol';
    volSlider.type = 'range';
    volSlider.min = '0';
    volSlider.max = '1';
    volSlider.step = '0.05';
    volSlider.value = '1';
    volSlider.setAttribute('aria-label', 'Volume');

    volGroup.appendChild(btnMute);
    volGroup.appendChild(volSlider);

    var btnFs = document.createElement('button');
    btnFs.className = 'vplayer-btn';
    btnFs.type = 'button';
    btnFs.setAttribute('aria-label', 'Enter fullscreen');
    btnFs.innerHTML = spriteIcon('Maximize');

    bar.appendChild(btnPlay);
    bar.appendChild(timeEl);
    bar.appendChild(seekWrap);
    bar.appendChild(volGroup);
    bar.appendChild(btnFs);
    wrap.appendChild(vid);
    wrap.appendChild(pulse);
    wrap.appendChild(bar);

    var hideTimer = null;
    var seeking = false;
    var lastVolume = 1;

    function setBtnIcon(btn, name) {
      var use = btn.querySelector('use');
      if (use) use.setAttribute('href', '/assets/library-icons.svg#' + name);
    }

    function fmt(s) {
      s = Math.floor(s || 0);
      var h = Math.floor(s / 3600);
      var m = Math.floor((s % 3600) / 60);
      var r = s % 60;
      if (h > 0) return h + ':' + String(m).padStart(2, '0') + ':' + String(r).padStart(2, '0');
      return m + ':' + String(r).padStart(2, '0');
    }

    function reveal() {
      wrap.classList.remove('vp-hidden');
      clearTimeout(hideTimer);
      if (!vid.paused && !vid.ended) {
        hideTimer = setTimeout(function () { wrap.classList.add('vp-hidden'); }, 3000);
      }
    }

    function syncState() {
      var playing = !vid.paused && !vid.ended;
      setBtnIcon(btnPlay, playing ? 'Pause' : 'Play');
      btnPlay.setAttribute('aria-label', playing ? 'Pause video' : 'Play video');
      setBtnIcon(pulseBtn, playing ? 'Pause' : 'Play');
      pulseBtn.setAttribute('aria-label', playing ? 'Pause video' : 'Play video');
      wrap.classList.toggle('vp-playing', playing);
      if (!playing) { clearTimeout(hideTimer); wrap.classList.remove('vp-hidden'); }
      else reveal();
    }

    function syncVolume() {
      var muted = vid.muted || vid.volume === 0;
      var icon = muted ? 'VolumeX' : vid.volume < 0.5 ? 'Volume1' : 'Volume2';
      setBtnIcon(btnMute, icon);
      btnMute.setAttribute('aria-label', muted ? 'Unmute video' : 'Mute video');
      volSlider.value = muted ? '0' : String(vid.volume);
    }

    function syncFullscreen() {
      var isFs = document.fullscreenElement === wrap;
      setBtnIcon(btnFs, isFs ? 'Minimize' : 'Maximize');
      btnFs.setAttribute('aria-label', isFs ? 'Exit fullscreen' : 'Enter fullscreen');
    }

    function updateProgress() {
      var dur = Number.isFinite(vid.duration) ? vid.duration : 0;
      var cur = vid.currentTime || 0;
      var pct = dur ? Math.min(100, Math.max(0, (cur / dur) * 100)) : 0;
      seekFill.style.width = pct + '%';
      timeEl.textContent = fmt(cur) + ' / ' + fmt(dur);
      seekWrap.setAttribute('aria-valuenow', String(Math.round(pct)));
      seekWrap.setAttribute('aria-valuetext', fmt(cur) + ' of ' + fmt(dur));
      if (dur && vid.buffered.length) {
        var bufPct = Math.min(100, (vid.buffered.end(vid.buffered.length - 1) / dur) * 100);
        seekBuf.style.width = bufPct + '%';
      }
    }

    function doSeek(e) {
      var r = seekWrap.getBoundingClientRect();
      if (!r.width) return;
      var x = e.clientX !== undefined ? e.clientX : (e.touches ? e.touches[0].clientX : 0);
      var pct = Math.max(0, Math.min(1, (x - r.left) / r.width));
      vid.currentTime = pct * (vid.duration || 0);
      updateProgress();
    }

    seekWrap.addEventListener('pointerdown', function (e) {
      e.preventDefault();
      e.stopPropagation();
      seekWrap.setPointerCapture(e.pointerId);
      seeking = true;
      seekWrap.classList.add('is-seeking');
      doSeek(e);
      reveal();
    });
    seekWrap.addEventListener('pointermove', function (e) {
      if (seeking) { doSeek(e); }
    });
    seekWrap.addEventListener('pointerup', function () {
      seeking = false;
      seekWrap.classList.remove('is-seeking');
    });
    seekWrap.addEventListener('pointercancel', function () {
      seeking = false;
      seekWrap.classList.remove('is-seeking');
    });
    seekWrap.addEventListener('keydown', function (e) {
      var dur = vid.duration || 0;
      if (!dur) return;
      var handled = true;
      if (e.key === 'ArrowLeft') vid.currentTime = Math.max(0, vid.currentTime - 5);
      else if (e.key === 'ArrowRight') vid.currentTime = Math.min(dur, vid.currentTime + 5);
      else if (e.key === 'PageDown') vid.currentTime = Math.max(0, vid.currentTime - 15);
      else if (e.key === 'PageUp') vid.currentTime = Math.min(dur, vid.currentTime + 15);
      else if (e.key === 'Home') vid.currentTime = 0;
      else if (e.key === 'End') vid.currentTime = dur;
      else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
        updateProgress();
        reveal();
      }
    });

    function togglePlay(e) {
      if (e) e.stopPropagation();
      reveal();
      if (vid.paused || vid.ended) vid.play().catch(function () {});
      else vid.pause();
    }

    pulseBtn.addEventListener('click', togglePlay);
    vid.addEventListener('click', togglePlay);
    btnPlay.addEventListener('click', togglePlay);

    btnMute.addEventListener('click', function (e) {
      e.stopPropagation();
      if (vid.muted || vid.volume === 0) {
        vid.muted = false;
        vid.volume = lastVolume > 0 ? lastVolume : 0.7;
      } else {
        lastVolume = vid.volume;
        vid.muted = true;
      }
      syncVolume();
      reveal();
    });

    volSlider.addEventListener('click', function (e) { e.stopPropagation(); });
    volSlider.addEventListener('input', function (e) {
      e.stopPropagation();
      var v = parseFloat(volSlider.value);
      vid.volume = Number.isFinite(v) ? v : 1;
      vid.muted = vid.volume === 0;
      if (vid.volume > 0) lastVolume = vid.volume;
      syncVolume();
      reveal();
    });

    btnFs.addEventListener('click', function (e) {
      e.stopPropagation();
      if (document.fullscreenElement) {
        document.exitFullscreen();
      } else if (wrap.requestFullscreen) {
        wrap.requestFullscreen();
      } else if (vid.webkitEnterFullscreen) {
        vid.webkitEnterFullscreen();
      }
    });

    wrap.addEventListener('fullscreenchange', syncFullscreen);
    vid.addEventListener('play', syncState);
    vid.addEventListener('pause', syncState);
    vid.addEventListener('ended', syncState);
    vid.addEventListener('volumechange', syncVolume);
    vid.addEventListener('timeupdate', updateProgress);
    vid.addEventListener('loadedmetadata', updateProgress);
    vid.addEventListener('progress', updateProgress);

    wrap.addEventListener('mousemove', function () { reveal(); });
    wrap.addEventListener('touchstart', function () { reveal(); }, { passive: true });

    syncVolume();
    vid.play().catch(function () {});
    return wrap;
  };
})();
