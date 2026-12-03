import { afterEach, describe, expect, it, vi } from 'vitest'

import { syncCdnZone } from '@/cdn/service'

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ArvanCloud sync', () => {
  it('unwraps {data}, sends the key verbatim, reads ns_keys and updates an existing lowercase record', async () => {
    const calls: Array<{ body: string; headers: Record<string, string>; method: string; url: string }> = []
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const method = String(init?.method ?? 'GET')
      const headers = (init?.headers ?? {}) as Record<string, string>
      const body = String(init?.body ?? '')
      calls.push({ body, headers, method, url })

      if (method === 'GET' && url.endsWith('/domains/example.com')) {
        return jsonResponse({
          data: {
            ns_keys: ['l.ns.arvancdn.ir', 'w.ns.arvancdn.ir'],
            status: 'active',
          },
        })
      }
      if (method === 'GET' && url.endsWith('/domains/example.com/dns-records')) {
        return jsonResponse({
          data: [
            {
              id: 'record-a',
              name: '@',
              type: 'a',
              value: [{ ip: '1.2.3.4' }],
            },
          ],
        })
      }
      if (method === 'PUT' && url.endsWith('/dns-records/record-a')) {
        return jsonResponse({ data: { id: 'record-a' } })
      }
      if (method === 'PUT' && url.endsWith('/dns-records/record-a/cloud')) {
        return jsonResponse({ data: [] })
      }
      if (method === 'PATCH' && (url.endsWith('/ssl') || url.endsWith('/caching'))) {
        return jsonResponse({ data: [] })
      }
      if (method === 'PATCH' && (url.endsWith('/waf') || url.endsWith('/ddos'))) {
        return jsonResponse({ message: 'not found' }, 404)
      }
      return jsonResponse({ message: `unexpected ${method} ${url}` }, 500)
    })
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch)

    const result = await syncCdnZone({
      active: true,
      cache: { alwaysOnline: false, browserTtl: 3600, developmentMode: false },
      credentials: { apiToken: 'Apikey test-token' },
      dnsRecords: [{ content: '1.2.3.4', name: '@', proxied: true, type: 'A' }],
      hsts: { enabled: false, includeSubdomains: false, maxAge: 15552000, preload: false },
      id: 'zone-1',
      provider: 'arvancloud',
      security: { ddosMode: 'off', wafMode: 'detect' },
      ssl: { alwaysUseHttps: true, minimumTls: '1.2' },
      zoneName: 'example.com',
    })

    expect(result.status).toBe('active')
    expect(result.nameservers).toEqual(['l.ns.arvancdn.ir', 'w.ns.arvancdn.ir'])

    const zoneCall = calls.find((call) => call.url.endsWith('/domains/example.com'))
    expect(zoneCall?.headers.authorization).toBe('Apikey test-token')

    // The existing lowercase record is adopted and updated, not duplicated.
    expect(calls.some((call) => call.method === 'PUT' && call.url.endsWith('/dns-records/record-a'))).toBe(true)
    expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/dns-records'))).toBe(false)

    const ssl = calls.find((call) => call.method === 'PATCH' && call.url.endsWith('/ssl'))
    expect(JSON.parse(ssl!.body)).toMatchObject({
      hsts_max_age: '6mo',
      hsts_subdomain: false,
      https_redirect: true,
      tls_version: 'TLSv1.2',
    })
    const caching = calls.find((call) => call.method === 'PATCH' && call.url.endsWith('/caching'))
    expect(JSON.parse(caching!.body)).toMatchObject({
      cache_browser: '1h',
      cache_consistent_uptime: false,
      cache_developer_mode: false,
    })

    expect(result.actions).toContainEqual({
      detail: 'provider does not expose this endpoint',
      name: 'waf-mode',
      state: 'blocked',
    })
  })
})
