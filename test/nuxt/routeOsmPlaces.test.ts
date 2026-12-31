import { createError, readBody } from 'h3'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RouteOsmPlaces } from '#shared/types/routes'
import type { OsmPlace } from '#shared/utils/osmPlaces'
import type { LngLat } from '#shared/utils/routes'

const TRACK: LngLat[] = [[6.1, 45.9], [6.12, 45.9]]
const WATER: OsmPlace = { id: 'n1', type: 'water', coordinates: [6.105, 45.9002] }
const SAVED: RouteOsmPlaces = { places: [WATER], searched_at: '2026-12-01T10:00:00.000Z' }

const { searchOsmPlaces } = vi.hoisted(() => ({ searchOsmPlaces: vi.fn() }))
mockNuxtImport('searchOsmPlaces', () => searchOsmPlaces)

let saveFails = false
registerEndpoint('/api/routes/r1/osm-places', {
  method: 'PUT',
  handler: async (event) => {
    if (saveFails) throw createError({ statusCode: 500, statusMessage: 'Panne' })
    const { places } = await readBody<{ places: OsmPlace[] }>(event)
    return { places, searched_at: '2026-12-31T10:00:00.000Z' }
  },
})

async function openRoute(saved: RouteOsmPlaces | null) {
  let osm!: ReturnType<typeof useRouteOsmPlaces>
  const page = await mountSuspended(defineComponent({
    setup() {
      osm = useRouteOsmPlaces('r1', ref(TRACK), saved)
      return () => null
    },
  }))
  await flushPromises()
  return { osm, page }
}

// A page left open would search too when the next test shows the places: they share the preference.
enableAutoUnmount(afterEach)

beforeEach(() => {
  saveFails = false
  searchOsmPlaces.mockReset().mockResolvedValue([WATER])
  usePreferencesStore().set('osmPlaces', false)
})

describe('useRouteOsmPlaces', () => {
  it('searches nothing when a route opens with the places hidden', async () => {
    const { osm } = await openRoute(null)
    expect(searchOsmPlaces).not.toHaveBeenCalled()
    expect(osm.shown.value).toBe(false)
  })

  it('searches the first time the places are shown, once', async () => {
    const { osm } = await openRoute(null)
    osm.shown.value = true
    await vi.waitFor(() => expect(osm.places.value).toEqual([WATER]))
    osm.shown.value = false
    await nextTick()
    osm.shown.value = true
    await flushPromises()
    expect(searchOsmPlaces).toHaveBeenCalledTimes(1)
  })

  it('searches a route never searched as it opens when the member shows the places', async () => {
    usePreferencesStore().set('osmPlaces', true)
    const { osm } = await openRoute(null)
    await vi.waitFor(() => expect(osm.places.value).toEqual([WATER]))
    expect(searchOsmPlaces).toHaveBeenCalledTimes(1)
  })

  it('shows the saved places without a search', async () => {
    const { osm } = await openRoute(SAVED)
    osm.shown.value = true
    await flushPromises()
    expect(osm.places.value).toEqual([WATER])
    expect(searchOsmPlaces).not.toHaveBeenCalled()
  })

  it('finds the missing places for the offline copy without showing them', async () => {
    const { osm } = await openRoute(null)
    expect(await osm.findForOffline()).toBe('found')
    expect(osm.places.value).toEqual([WATER])
    expect(osm.shown.value).toBe(false)
    expect(await osm.findForOffline()).toBe('saved')
    expect(searchOsmPlaces).toHaveBeenCalledTimes(1)
  })

  it('waits for the search already running rather than starting another', async () => {
    let answer!: (places: OsmPlace[]) => void
    searchOsmPlaces.mockReturnValue(new Promise(resolve => (answer = resolve)))
    const { osm } = await openRoute(null)
    osm.shown.value = true
    await nextTick()
    const found = osm.findForOffline()
    answer([WATER])
    expect(await found).toBe('found')
    expect(searchOsmPlaces).toHaveBeenCalledTimes(1)
  })

  it('goes on searching for the offline copy when the member leaves the page, not otherwise', async () => {
    const signals: AbortSignal[] = []
    searchOsmPlaces.mockImplementation((_track: LngLat[], signal: AbortSignal) => {
      signals.push(signal)
      return new Promise(() => {})
    })
    const prepared = await openRoute(null)
    void prepared.osm.findForOffline()
    prepared.page.unmount()
    expect(signals[0]!.aborted).toBe(false)

    const shown = await openRoute(null)
    shown.osm.shown.value = true
    await nextTick()
    shown.page.unmount()
    expect(signals[1]!.aborted).toBe(true)
  })

  it('never fails the offline copy when the search or the save fails', async () => {
    const { osm } = await openRoute(null)
    searchOsmPlaces.mockRejectedValueOnce(new Error('busy'))
    expect(await osm.findForOffline()).toBe('missing')
    saveFails = true
    expect(await osm.findForOffline()).toBe('missing')
    expect(osm.failure.value).toBeTruthy()
  })
})
