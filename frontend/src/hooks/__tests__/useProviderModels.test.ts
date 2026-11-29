import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { useProviderModels, clearProviderModelsCache, PROVIDER_MODELS_TTL_MS } from '../useApi'

/**
 * The model catalogue hook, used by the Providers tab so an Ollama Cloud edit
 * gets the same live list the setup wizard has.
 *
 * Four states must stay distinguishable — collapsing them is how the UI ends
 * up claiming "no models" when it merely could not ask:
 *
 *   idle / not-fetched   -> no list (plain input)
 *   fetched with models  -> the list
 *   fetched, empty       -> an empty list, and `reached === true`
 *   fetch FAILED         -> `error` set, `reached === false`
 */

const fetchMock = vi.fn()

beforeEach(() => {
  fetchMock.mockReset()
  // The cache is module-level (it outlives a component on purpose), so every
  // test must start from a known state or it inherits the previous one.
  clearProviderModelsCache()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function json(status: number, body: unknown) {
  return {
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
  } as Response
}

describe('useProviderModels', () => {
  it('fetches the catalogue for the given provider', async () => {
    fetchMock.mockResolvedValue(json(200, [{ name: 'gemma4:31b', contextWindow: 0 }]))
    const { result } = renderHook(() => useProviderModels('ollama-cloud'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.models).toEqual(['gemma4:31b'])
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/providers/ollama-cloud/models'),
    )
  })

  it('reports a reachable-but-empty catalogue as empty, not as a failure', async () => {
    fetchMock.mockResolvedValue(json(200, []))
    const { result } = renderHook(() => useProviderModels('ollama-cloud'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.models).toEqual([])
    expect(result.current.reached).toBe(true)
    expect(result.current.error).toBeNull()
  })

  it('reports an unreachable catalogue as an error and remembers the count', async () => {
    fetchMock.mockResolvedValue(json(502, { error: 'Ollama Cloud is unreachable' }))
    const { result } = renderHook(() => useProviderModels('ollama-cloud'))

    await waitFor(() => expect(result.current.loading).toBe(false))
    expect(result.current.reached).toBe(false)
    expect(result.current.error).toBe('Ollama Cloud is unreachable')
    // Never an empty list masquerading as an answer.
    expect(result.current.models).toBeNull()
  })

  it('does not fetch when the provider is null', async () => {
    const { result } = renderHook(() => useProviderModels(null))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(result.current.models).toBeNull()
    expect(result.current.loading).toBe(false)
  })

  it('re-fetches when the provider changes', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('ollama-cloud')
        ? json(200, [{ name: 'gemma4:31b' }])
        : json(200, [{ name: 'llama3.2' }]),
    )
    const { result, rerender } = renderHook(({ p }: { p: string | null }) => useProviderModels(p), {
      initialProps: { p: 'ollama-cloud' as string | null },
    })
    await waitFor(() => expect(result.current.models).toEqual(['gemma4:31b']))

    rerender({ p: 'ollama' })
    await waitFor(() => expect(result.current.models).toEqual(['llama3.2']))
  })

  it('discards a stale response for a provider the caller moved away from', async () => {
    let resolveSlow: ((r: Response) => void) | undefined
    fetchMock.mockImplementation((url: string) => {
      if (url.includes('ollama-cloud')) {
        return new Promise<Response>((res) => { resolveSlow = res })
      }
      return Promise.resolve(json(200, [{ name: 'llama3.2' }]))
    })
    const { result, rerender } = renderHook(({ p }: { p: string | null }) => useProviderModels(p), {
      initialProps: { p: 'ollama-cloud' as string | null },
    })
    rerender({ p: 'ollama' })
    await waitFor(() => expect(result.current.models).toEqual(['llama3.2']))

    // The slow cloud response lands late; it must not overwrite the local list.
    resolveSlow?.(json(200, [{ name: 'gemma4:31b' }]))
    await new Promise((r) => setTimeout(r, 20))
    expect(result.current.models).toEqual(['llama3.2'])
  })
})

describe('useProviderModels — TTL cache', () => {
  it('does not refetch a catalogue it fetched moments ago', async () => {
    fetchMock.mockResolvedValue(json(200, [{ name: 'gemma4:31b' }]))
    const first = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(first.result.current.models).toEqual(['gemma4:31b']))
    first.unmount()

    // Re-selecting the provider (remount, or clicking it again) must not hit
    // the network again inside the TTL. This is the whole point: the Providers
    // tab re-mounts the form on every click.
    const second = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(second.result.current.models).toEqual(['gemma4:31b']))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refetches once the TTL has elapsed', async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockResolvedValue(json(200, [{ name: 'gemma4:31b' }]))
      const first = renderHook(() => useProviderModels('ollama-cloud'))
      await vi.waitFor(() => expect(first.result.current.models).toEqual(['gemma4:31b']))
      first.unmount()

      vi.advanceTimersByTime(PROVIDER_MODELS_TTL_MS + 1)

      const second = renderHook(() => useProviderModels('ollama-cloud'))
      await vi.waitFor(() => expect(second.result.current.models).toEqual(['gemma4:31b']))
      expect(fetchMock).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('caches per provider, not globally', async () => {
    fetchMock.mockImplementation(async (url: string) =>
      url.includes('ollama-cloud') ? json(200, [{ name: 'gemma4:31b' }]) : json(200, [{ name: 'llama3.2' }]),
    )
    const a = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(a.result.current.models).toEqual(['gemma4:31b']))
    a.unmount()

    const b = renderHook(() => useProviderModels('ollama'))
    await waitFor(() => expect(b.result.current.models).toEqual(['llama3.2']))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does NOT cache a failure — the next click must retry', async () => {
    fetchMock.mockResolvedValueOnce(json(502, { error: 'unreachable' }))
    const first = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(first.result.current.error).toBe('unreachable'))
    first.unmount()

    // Caching an absence of evidence would pin a transient outage in place for
    // the whole TTL, so a recovered endpoint would still look broken.
    fetchMock.mockResolvedValueOnce(json(200, [{ name: 'gemma4:31b' }]))
    const second = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(second.result.current.models).toEqual(['gemma4:31b']))
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('serves a cached catalogue without a loading flash', async () => {
    fetchMock.mockResolvedValue(json(200, [{ name: 'gemma4:31b' }]))
    const first = renderHook(() => useProviderModels('ollama-cloud'))
    await waitFor(() => expect(first.result.current.models).toEqual(['gemma4:31b']))
    first.unmount()

    const second = renderHook(() => useProviderModels('ollama-cloud'))
    // First render of a cache hit already has the data.
    expect(second.result.current.loading).toBe(false)
    expect(second.result.current.models).toEqual(['gemma4:31b'])
  })
})
