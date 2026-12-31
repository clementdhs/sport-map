import type { Ref } from 'vue'
import type { RouteOsmPlaces } from '#shared/types/routes'
import type { OsmPlace } from '#shared/utils/osmPlaces'
import type { LngLat } from '#shared/utils/routes'

// For the offline copy: the places were already saved, were found just now, or are still missing.
export type OsmPlacesLookup = 'saved' | 'found' | 'missing'

// The useful places of a route (#52) on its page, shown only to a member who asked for them (#348, the `osmPlaces`
// preference): those saved with it, searched in OpenStreetMap when there are none (never searched, or its track
// changed since) and they are shown or the route is prepared for offline use, then only on request. The answer is
// saved for every member and for follow mode, offline included.
export function useRouteOsmPlaces(routeId: string, coordinates: Ref<LngLat[]>, saved: RouteOsmPlaces | null) {
  const errorMessage = useErrorMessage()
  const shown = usePreference('osmPlaces')
  const places = ref<OsmPlace[]>(saved?.places ?? [])
  const searchedAt = ref<string | null>(saved?.searched_at ?? null)
  const searching = ref(false)
  const failure = ref<string | null>(null)
  let controller: AbortController | undefined
  let running: Promise<boolean> | undefined

  // Whether places were found and saved (none nearby counts); a failure is kept for the page, never thrown.
  function search(): Promise<boolean> {
    const started = (running = searchAndSave().finally(() => {
      if (running === started) running = undefined
    }))
    return started
  }

  async function searchAndSave(): Promise<boolean> {
    controller?.abort()
    const current = (controller = new AbortController())
    searching.value = true
    failure.value = null
    try {
      const found = await searchOsmPlaces(coordinates.value, current.signal)
      const result = await $fetch<RouteOsmPlaces>(`/api/routes/${routeId}/osm-places`, { method: 'PUT', body: { places: found } })
      places.value = result.places
      searchedAt.value = result.searched_at
      // A copy prepared for offline use would otherwise keep the old places.
      refreshOfflineRoutePages(routeId).catch(error => console.warn('[osm-places] offline copy', error))
      return true
    }
    catch (error) {
      if (!current.signal.aborted) failure.value = errorMessage(error)
      return false
    }
    finally {
      if (controller === current) searching.value = false
    }
  }

  async function searchIfMissing(): Promise<OsmPlacesLookup> {
    if (!running) {
      if (searchedAt.value) return 'saved'
      if (!navigator.onLine || coordinates.value.length < 2) return 'missing'
    }
    return await (running ?? search()) ? 'found' : 'missing'
  }

  // The offline copy goes on when the member leaves the page (to follow the route, say), and so does its search.
  let neededOffline = false
  async function findForOffline(): Promise<OsmPlacesLookup> {
    neededOffline = true
    try {
      return await searchIfMissing()
    }
    finally {
      neededOffline = false
    }
  }

  // Off until mounted, so this also runs as the page opens for a member who shows the places.
  watch(shown, (on) => {
    if (on) searchIfMissing()
  })
  onBeforeUnmount(() => {
    if (!neededOffline) controller?.abort()
  })

  return { shown, places, searchedAt, searching, failure, search, findForOffline }
}
