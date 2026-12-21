# Security Policy

## Deployment model

Run GeoMetrikks on a trusted LAN or VPN. The app serves plain HTTP.
The built-in login uses one administrator account and a session cookie.

If you need access over the internet, put a reverse proxy with TLS in front of GeoMetrikks.
Restrict direct access to the app port to that proxy.

- If you use the built-in login, keep it enabled behind the proxy.
- If the proxy authenticates every request, you can use a service such as Authelia or Authentik for login.
  If you disable the built-in login, anyone who bypasses the proxy can read logs and make changes through the API.
  Only after you restrict access to the port, set `APP_AUTH_DISABLED=true` to disable the built-in login.

GeoMetrikks stores sessions in PostgreSQL. Sessions survive a normal restart.
If you change who can log in, GeoMetrikks revokes existing sessions at the next startup.

- The health probes `/health` and `/health/ready` accept requests without credentials.
- Keep `APP_DEBUG` off in production. With `APP_DEBUG=true`, error responses can include tracebacks.
- GeoMetrikks sends the MaxMind license key only to `download.maxmind.com` over HTTPS.

## Reporting a vulnerability

Report vulnerabilities privately. A public issue can expose details before a fix is available.

1. Open the GeoMetrikks repository on GitHub.
2. Select **Security > Advisories**.
3. Select **Report a vulnerability**.

This is a hobby project. Response times vary.
