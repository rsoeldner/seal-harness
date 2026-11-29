import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup, fireEvent } from '@testing-library/react'
import { ProvidersView } from '../ProvidersView'
import type { ProviderDetail } from '../../types'
import { clearProviderModelsCache } from '../../hooks/useApi'

/**
 * The Providers tab must offer the same live model picker as the setup wizard,
 * and must report what it fetched.
 *
 * The count line is the operator-facing claim, so it has three distinct forms:
 *
 *   "fetched 25 models from the Ollama API"   -- a successful read
 *   "... has no models ..."                   -- a real empty catalogue
 *   "could not fetch ... <reason>"            -- we could not ask
 *
 * The last two must not look alike.
 */

const fetchMock = vi.fn()

function provider(over: Partial<ProviderDetail> = {}): ProviderDetail {
  return {
    name: 'ollama-cloud',
    type: 'ollama-cloud',
    isDefault: false,
    defaultModel: 'gemma4:31b',
    models: [],
    baseUrl: null,
    authStatus: 'configured',
    requiresBaseUrl: false,
    requiresName: false,
    ...over,
  } as ProviderDetail
}

function wire(opts: { providers: ProviderDetail[]; catalogue?: unknown; catalogueStatus?: number }) {
  fetchMock.mockImplementation(async (url: string) => {
    const ok = (body: unknown, status = 200) =>
      ({ status, ok: status >= 200 && status < 300, json: async () => body }) as Response
    if (url.includes('/models')) return ok(opts.catalogue ?? [], opts.catalogueStatus ?? 200)
    if (url === '/api/providers/all') return ok(opts.providers)
    if (url === '/api/providers/default') return ok({ provider: null })
    return ok({})
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  // The catalogue cache is module-level and outlives a test, so each case must
  // start cold — otherwise the previous case's success is served instead of
  // this case's stubbed response.
  clearProviderModelsCache()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('ProvidersView — Ollama Cloud catalogue', () => {
  it('fetches the models from the endpoint when editing Ollama Cloud', async () => {
    wire({
      providers: [provider()],
      catalogue: [
        { name: 'gemma4:31b', contextWindow: 0 },
        { name: 'kimi-k3', contextWindow: 0 },
      ],
    })
    render(<ProvidersView />)
    await waitFor(() => expect(screen.getByText(/ollama cloud/i)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/ollama cloud/i))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/api/providers/ollama-cloud/models'),
      ),
    )
  })

  it('reports how many models were fetched', async () => {
    wire({
      providers: [provider()],
      catalogue: [{ name: 'gemma4:31b' }, { name: 'kimi-k3' }],
    })
    render(<ProvidersView />)
    await waitFor(() => expect(screen.getByText(/ollama cloud/i)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/ollama cloud/i))

    await waitFor(() =>
      expect(screen.getByTestId('provider-model-source')).toHaveTextContent(
        /fetched 2 models from the Ollama API/i,
      ),
    )
  })

  it('says so when the catalogue is reachable but empty', async () => {
    wire({ providers: [provider()], catalogue: [] })
    render(<ProvidersView />)
    await waitFor(() => expect(screen.getByText(/ollama cloud/i)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/ollama cloud/i))

    await waitFor(() =>
      expect(screen.getByTestId('provider-model-source')).toHaveTextContent(/no models/i),
    )
  })

  it('reports a failed fetch as a failure, never as an empty catalogue', async () => {
    wire({
      providers: [provider()],
      catalogue: { error: 'Ollama Cloud is unreachable' },
      catalogueStatus: 502,
    })
    render(<ProvidersView />)
    await waitFor(() => expect(screen.getByText(/ollama cloud/i)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/ollama cloud/i))

    await waitFor(() =>
      expect(screen.getByTestId('provider-model-source')).toHaveTextContent(/could not fetch/i),
    )
    expect(screen.getByTestId('provider-model-source')).toHaveTextContent(/unreachable/i)
  })

  it('does not claim a fetch for a provider with no catalogue', async () => {
    wire({
      providers: [provider({ name: 'anthropic', type: 'anthropic', defaultModel: 'claude-opus-4-8' })],
    })
    render(<ProvidersView />)
    await waitFor(() => expect(screen.getByText(/anthropic/i)).toBeInTheDocument())
    fireEvent.click(screen.getByText(/anthropic/i))

    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('provider-model-source')).not.toBeInTheDocument()
  })
})
