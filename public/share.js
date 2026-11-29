(async function () {
  const token = location.pathname.split('/')[2];
  const $ = id => document.getElementById(id);

  const card = $('shareCard');
  const mediaWrap = $('mediaWrap');
  const loading = $('loading');
  const statusLabel = $('statusLabel');

  function showMessage(text) {
    loading.textContent = '// ' + text;
    loading.hidden = false;
    card.hidden = true;
    statusLabel.textContent = 'ERROR';
  }

  try {
    const res = await fetch('/s/' + token + '/meta');
    if (!res.ok) {
      showMessage('LINK EXPIRED OR NOT FOUND');
      return;
    }

    const meta = await res.json();
    const src = '/s/' + token + '/file';
    const isJpegXr = /\.jxr$/i.test(meta.name);
    $('shareDownload').href = src;
    $('shareDownload').download = meta.name;
    const expires = new Date(meta.expiresAt);
    const now = new Date();
    const diffHours = Math.max(0, Math.round((expires - now) / (1000 * 60 * 60)));

    // Update Meta
    $('filename').textContent = meta.name;
    $('fileType').textContent = (meta.type === 'video' ? 'VIDEO CLIP' : 'IMAGE CAPTURE') + ' · ' + meta.name.split('.').pop().toUpperCase();
    $('expiry').textContent = '// EXPIRES IN ' + diffHours + ' HOURS (' + expires.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ')';
    statusLabel.textContent = 'READY TO VIEW';

    // Insert Media
    mediaWrap.innerHTML = '';
    if (meta.type === 'video') {
      const player = window.buildVideoPlayer(src);
      mediaWrap.appendChild(player);
    } else if (isJpegXr) {
      statusLabel.textContent = 'SHARED JPEG XR';
      mediaWrap.appendChild(window.buildJpegXrViewer(meta.name, '/s/' + token + '/rendition'));
    } else {
      const img = document.createElement('img');
      img.src = src;
      img.alt = meta.name;
      mediaWrap.appendChild(img);
    }

    loading.hidden = true;
    card.hidden = false;
    document.title = 'stash · ' + meta.name;

  } catch (err) {
    console.error(err);
    showMessage('FAILED TO LOAD DATA');
  }
})();
