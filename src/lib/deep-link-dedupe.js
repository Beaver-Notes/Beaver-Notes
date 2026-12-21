export function createDeepLinkDeduper(windowMs = 3000) {
  let lastUrl = '';
  let lastAt = 0;

  return function shouldHandle(url, now = Date.now()) {
    if (!url) return false;
    if (url === lastUrl && now - lastAt < windowMs) return false;
    lastUrl = url;
    lastAt = now;
    return true;
  };
}
