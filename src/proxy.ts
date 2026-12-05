import { NextResponse, type NextRequest } from 'next/server'

import {
  adminFrameAncestors,
  EMBED_EXIT_COOKIE,
  embedExitCookies,
  isTopLevelNavigation,
} from '@/lib/adminFrame'
import { EMBED_MARKER_COOKIE } from '@/lib/embed'
import { defaultLocale, isLocale } from '@/lib/locales'
import { TOROB_PRODUCTS_PATH } from '@/lib/slug'
import { bearerToken, parseShowcaseToken } from '@/showcase/token'

/**
 * Turns a request on a customer domain into a route under `[domain]`:
 * `acme.localhost/en/about` → `/acme.localhost/en/about`.
 *
 * `proxy.ts`, not `middleware.ts`: Next 16 deprecated that filename and warns on
 * every boot. Same contract, same `config.matcher`, exported as `proxy`.
 *
 * PLAN §5 put this in `next.config`'s `rewrites()`. It lives here instead because
 * `x-locale` already requires an interception on every request, so the rewrite is
 * one extra call in code that runs anyway — cheaper than a second host-matching
 * regex in another file, and the locale and the domain are parsed from the same
 * segments.
 *
 * `x-locale` exists because `<html lang dir>` is set in the root layout, which sits
 * above `[domain]` and receives no params. Direction is per-locale, so it has to be
 * resolved server-side or the page flashes the wrong direction on load.
 */
export const config = {
  /**
   * Everything except Payload's own API and static assets. `/api` must stay
   * untouched or Payload's routes disappear; blocking it on customer domains is the
   * proxy's job (PLAN §5), not app code's. `/media` is served from `public/` —
   * static files are resolved after middleware, so a rewrite 404s them.
   *
   * `robots.txt` and `sitemap.xml` are deliberately *not* excluded any more. They
   * used to be, back when `next-sitemap` wrote them into `public/` at build time —
   * one file, one origin, for a deployment that serves many. They are now per-site
   * route handlers under `[domain]`, so they have to go through the host rewrite
   * like every other page; excluding them serves 404s.
   *
   * `/admin` is matched but never rewritten — see `adminLanguage`.
   */
  matcher: ['/((?!next|_next|media|favicon).*)'],
}

/** Payload's admin-language cookie. `cookiePrefix` is left at its default. */
const LANGUAGE_COOKIE = 'payload-lng'

/**
 * Payload picks the admin's language from `payload-lng`, then `Accept-Language`,
 * then `i18n.fallbackLanguage` — so on a Persian-first platform an editor whose
 * Windows advertises `en-US` (most of them) gets an English admin, and
 * `fallbackLanguage: 'fa'` never gets a say.
 *
 * Setting the cookie only when it is absent makes Persian the default and leaves
 * the account's own language selector — which writes the same cookie — in charge.
 */
const adminLanguage = (req: NextRequest): NextResponse => {
  if (req.cookies.has(LANGUAGE_COOKIE)) return NextResponse.next()

  // On the request as well as the response: Payload reads the cookie while rendering
  // *this* request, so a response-only cookie would serve one English admin page
  // before taking effect.
  req.cookies.set(LANGUAGE_COOKIE, defaultLocale)

  const res = NextResponse.next({ request: { headers: req.headers } })
  res.cookies.set(LANGUAGE_COOKIE, defaultLocale, { path: '/', sameSite: 'lax' })

  return res
}

/** Same rule as `isSecureRequest` in `platformEmbed.ts`, which decided how the cookies were set. */
const isSecure = (req: NextRequest): boolean => {
  if (process.env.NODE_ENV === 'production') return true
  const proto = req.headers.get('x-forwarded-proto')
  if (proto) return proto.split(',')[0]?.trim() === 'https'
  return req.nextUrl.protocol === 'https:'
}

/**
 * `/admin`: drop a leaked embed session on a top-level visit (see `embedExitCookies`),
 * then the language cookie, then `frame-ancestors` from the runtime environment.
 */
const admin = (req: NextRequest): NextResponse => {
  if (
    req.cookies.has(EMBED_MARKER_COOKIE) &&
    !req.cookies.has(EMBED_EXIT_COOKIE) &&
    isTopLevelNavigation(req.headers)
  ) {
    const res = NextResponse.redirect(req.nextUrl, 307)
    // `payload` is the default `cookiePrefix`, which this config does not change.
    for (const cookie of embedExitCookies('payload-token', isSecure(req))) {
      res.headers.append('set-cookie', cookie)
    }
    res.headers.set('cache-control', 'no-store')
    return res
  }

  const res = adminLanguage(req)
  res.headers.set('Content-Security-Policy', adminFrameAncestors())
  return res
}

export function proxy(req: NextRequest): NextResponse {
  if (req.nextUrl.pathname.startsWith('/admin')) return admin(req)

  /**
   * A showcase theme talks to the CMS with a signed `eshobe_showcase_…` bearer
   * token. Rewrite its `/api/*` reads into the read-only runtime. Everything else
   * on `/api` is Payload and is left exactly as it was. The token is verified here
   * without a database read, so this adds no query to ordinary API traffic.
   */
  if (req.nextUrl.pathname.startsWith('/api')) {
    const showcase = parseShowcaseToken(bearerToken(req.headers as unknown as Headers))
    if (!showcase) return NextResponse.next()
    const url = req.nextUrl.clone()
    url.pathname = `/showcase-api/${showcase.showcaseId}/${showcase.datasetKey}${req.nextUrl.pathname}`
    return NextResponse.rewrite(url)
  }

  // Torob Product API v3 is a machine endpoint on the customer's own origin, not a
  // localized site page. Leave the exact path alone so the App Router route handler
  // receives it; every other `/torob…` URL remains an ordinary CMS page path.
  if (req.nextUrl.pathname === TOROB_PRODUCTS_PATH) return NextResponse.next()

  // `Host` carries the port in dev; `sites.domain` never does.
  const host = (req.headers.get('host') ?? '').split(':')[0]!.toLowerCase()

  const segments = req.nextUrl.pathname.split('/').filter(Boolean)
  // Bare `/` and `/about` have no locale segment — the site's own default applies,
  // resolved in `getSiteContext` where the site is known.
  const locale = isLocale(segments[0]) ? segments[0]! : ''

  const headers = new Headers(req.headers)
  // Unconditionally, not `if (locale)`: the header is copied from the incoming
  // request, so leaving it alone on an unprefixed path let a client send its own
  // `x-locale` and pick the rendered locale behind the URL's back.
  headers.set('x-locale', locale)

  const url = req.nextUrl.clone()
  url.pathname = `/${host}${req.nextUrl.pathname}`

  return NextResponse.rewrite(url, { request: { headers } })
}
