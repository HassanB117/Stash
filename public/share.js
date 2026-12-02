(async function () {
  const token = location.pathname.split('/')[2];
  const $ = id => document.getElementById(id);

  const card = $('shareCard');
  const mediaWrap = $('mediaWrap');
  const loading = $('loading');
  const shareError = $('shareError');
  const shareErrorDesc = $('shareErrorDesc');
  const statusLabel = $('statusLabel');

  function showMessage(text) {
    loading.hidden = true;
    card.hidden = true;
    if (shareError && shareErrorDesc) {
      shareErrorDesc.textContent = text;
      shareError.hidden = false;
    }
    statusLabel.textContent = 'Unavailable';
  }

  try {
    const res = await fetch('/s/' + token + '/meta');
    if (!res.ok) {
      showMessage('This link has expired or no longer exists.');
      return;
    }

    const meta = await res.json();
    const src = '/s/' + token + '/file';
    const isJpegXr = /\.jxr$/i.test(meta.name);
    $('shareDownload').href = src;
    $('shareDownload').download = meta.name;
    const expires = new Date(meta.expiresAt);
    $('filename').textContent = meta.name;
    $('fileType').textContent = (meta.type === 'video' ? 'Video' : 'Screenshot') + ' · ' + meta.name.split('.').pop().toUpperCase();
    $('expiry').textContent = 'Expires ' + expires.toLocaleString();
    statusLabel.textContent = 'Ready to view';

    mediaWrap.replaceChildren();
    if (meta.type === 'video') {
      mediaWrap.appendChild(window.buildVideoPlayer(src));
    } else if (isJpegXr) {
      statusLabel.textContent = 'Shared JPEG XR';
      mediaWrap.appendChild(window.buildJpegXrViewer(meta.name, '/s/' + token + '/rendition'));
    } else {
      const img = document.createElement('img');
      img.src = src;
      img.alt = meta.name;
      mediaWrap.appendChild(img);
    }

    loading.hidden = true;
    if (shareError) shareError.hidden = true;
    card.hidden = false;
    document.title = meta.name + ' · Stash';
  } catch (err) {
    console.error(err);
    showMessage('Could not load this capture. Reload to try again.');
  }
})();
