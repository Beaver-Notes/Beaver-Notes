// Fixes #471: a stalled native IPC during boot left the window completely
// blank — no message, and every menu action waits on the frontend that never
// mounted. This runs before the app bundle and only ever acts when nothing
// mounted, so a normal start never reaches it.
(function () {
  var BOOT_STALL_MS = 12000;

  function showBootDiagnostic() {
    var root = document.getElementById('app');
    // Mounted: the app owns the window, leave it alone.
    if (!root || root.childElementCount > 0) return;

    var dark = document.documentElement.classList.contains('dark');
    var wrap = document.createElement('div');
    wrap.setAttribute('role', 'alert');
    wrap.style.cssText =
      'display:flex;align-items:center;justify-content:center;' +
      'min-height:100dvh;padding:24px;box-sizing:border-box;' +
      'text-align:center;font-family:system-ui,sans-serif;' +
      'color:' + (dark ? '#f5f5f5' : '#171717') +
      ';background:' + (dark ? '#171717' : '#ffffff');

    var inner = document.createElement('div');

    var title = document.createElement('p');
    title.style.cssText = 'font-weight:600;margin:0 0 8px';
    title.textContent = 'Beaver Notes is taking longer than usual to start';
    inner.appendChild(title);

    var hint = document.createElement('p');
    hint.style.cssText =
      'font-size:14px;margin:0;color:' + (dark ? '#a3a3a3' : '#737373');
    hint.textContent =
      'Starting the app did not finish. Reload to try again, and report ' +
      'this on GitHub with what the window showed.';
    inner.appendChild(hint);

    var button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Reload';
    button.style.cssText =
      'margin-top:16px;padding:8px 16px;border:0;border-radius:8px;' +
      'cursor:pointer;font:inherit;' +
      'background:' + (dark ? '#f5f5f5' : '#171717') +
      ';color:' + (dark ? '#171717' : '#ffffff');
    button.addEventListener('click', function () {
      window.location.reload();
    });
    inner.appendChild(button);

    wrap.appendChild(inner);
    root.replaceChildren(wrap);
  }

  window.addEventListener('load', function () {
    setTimeout(showBootDiagnostic, BOOT_STALL_MS);
  });
})();
