const HOST_RE = /^[a-zA-Z0-9.-]+(:\d{1,5})?$|^\[[0-9a-fA-F:.]+\](:\d{1,5})?$/;

/**
 * Security headers for every response. The React build has no inline
 * scripts or styles, so a strict CSP works. connect-src names the socket's
 * ws/wss origin explicitly because older browsers don't treat 'self' as
 * covering it.
 */
export function securityHeaders() {
  return (req, res, next) => {
    const host = req.headers.host;
    const wsSrc =
      host && HOST_RE.test(host) ? ` ${req.protocol === "https" ? "wss" : "ws"}://${host}` : "";

    res.set({
      "Content-Security-Policy": [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' data:",
        `connect-src 'self'${wsSrc}`,
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Permissions-Policy":
        "camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()",
    });
    next();
  };
}
