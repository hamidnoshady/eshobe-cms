import { connect } from 'node:net'

/**
 * Public availability probe for a domain name.
 *
 * The ResellerArea contract has no availability command; its `GetDomainWhoisInfo`
 * only knows names the reseller account already holds (it answered "does not exist"
 * for live `google.com` and `graphite-arc.com`). Selling a registration on that
 * answer is unsafe, so availability is checked against the registry's own public
 * source instead:
 *
 * - `.ir` and its sub-zones: IRNIC WHOIS on `whois.nic.ir:43`.
 * - everything else: RDAP (`rdap.org` bootstrap; Verisign direct for com/net).
 *
 * `unknown` is a first-class answer. A timeout, a rate limit or an unrecognised
 * body must never be reported as "available".
 */
export type PublicDomainAvailability = 'available' | 'registered' | 'unknown'

export type AvailabilityProbe = {
  availability: PublicDomainAvailability
  source: 'rdap' | 'whois' | 'none'
  detail?: string
}

const WHOIS_HOST = 'whois.nic.ir'
const WHOIS_PORT = 43
const TIMEOUT_MS = 8_000

const IRNIC_NO_ENTRY = /(?:no entries found|%error:101)/i
const IRNIC_REGISTERED = /^(?:domain|nserver):/im

const whoisQuery = (domain: string): Promise<string> =>
  new Promise((resolve, reject) => {
    const socket = connect({ host: WHOIS_HOST, port: WHOIS_PORT })
    const chunks: Buffer[] = []
    let settled = false

    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve(Buffer.concat(chunks).toString('utf8'))
    }

    const timer = setTimeout(() => finish(new Error('whois timeout')), TIMEOUT_MS)
    timer.unref?.()

    socket.on('connect', () => socket.write(`${domain}\r\n`))
    socket.on('data', (chunk: Buffer) => chunks.push(chunk))
    socket.on('end', () => {
      clearTimeout(timer)
      finish()
    })
    socket.on('error', (error) => {
      clearTimeout(timer)
      finish(error)
    })
  })

export const classifyIrWhois = (answer: string): PublicDomainAvailability => {
  if (IRNIC_NO_ENTRY.test(answer)) return 'available'
  if (IRNIC_REGISTERED.test(answer)) return 'registered'
  return 'unknown'
}

const irWhois = async (domain: string): Promise<AvailabilityProbe> => {
  try {
    const answer = await whoisQuery(domain)
    const availability = classifyIrWhois(answer)
    return {
      availability,
      source: 'whois',
      ...(availability === 'unknown' ? { detail: 'unrecognised whois answer' } : {}),
    }
  } catch (error) {
    return {
      availability: 'unknown',
      source: 'whois',
      detail: error instanceof Error ? error.message : 'whois failed',
    }
  }
}

export const classifyRdap = (status: number, body: unknown): PublicDomainAvailability => {
  if (status === 404) return 'available'
  if (status < 200 || status >= 300) return 'unknown'
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'unknown'
  const record = body as { ldhName?: unknown; objectClassName?: unknown }
  return record.objectClassName === 'domain' || typeof record.ldhName === 'string'
    ? 'registered'
    : 'unknown'
}

const rdapUrl = (domain: string): string => {
  const encoded = encodeURIComponent(domain)
  if (domain.endsWith('.com')) return `https://rdap.verisign.com/com/v1/domain/${encoded}`
  if (domain.endsWith('.net')) return `https://rdap.verisign.com/net/v1/domain/${encoded}`
  return `https://rdap.org/domain/${encoded}`
}

const rdap = async (domain: string): Promise<AvailabilityProbe> => {
  try {
    const response = await fetch(rdapUrl(domain), {
      headers: { accept: 'application/rdap+json, application/json' },
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })

    if (response.status === 404) return { availability: 'available', source: 'rdap' }
    if (!response.ok && response.status !== 404) {
      return {
        availability: 'unknown',
        source: 'rdap',
        detail: `rdap responded ${response.status}`,
      }
    }

    const body = await response.json().catch(() => null)
    const availability = classifyRdap(response.status, body)
    return {
      availability,
      source: 'rdap',
      ...(availability === 'unknown' ? { detail: 'unrecognised rdap answer' } : {}),
    }
  } catch (error) {
    return {
      availability: 'unknown',
      source: 'rdap',
      detail: error instanceof Error ? error.message : 'rdap failed',
    }
  }
}

const isIr = (domain: string): boolean => domain === 'ir' || domain.endsWith('.ir')

export const probeDomainAvailability = async (domain: string): Promise<AvailabilityProbe> => {
  const normalized = domain.trim().toLowerCase().replace(/\.$/, '')
  // The caller validates with `isValidDomain`; keep this module safe on its own
  // because the name is also written to a TCP WHOIS query.
  if (!normalized || !/^[a-z0-9.-]+$/.test(normalized)) {
    return { availability: 'unknown', source: 'none' }
  }
  return isIr(normalized) ? irWhois(normalized) : rdap(normalized)
}
