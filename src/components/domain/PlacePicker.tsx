// A place field: saved places first, then Google address suggestions. Picking an address shows it at once while the map pin
// is looked up (Photon/OSM, worker/geo/geocode.ts) and the place is saved; `onPendingChange` lets a form wait for it.
import { Loader2, MapPin } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { placeName } from "@shared/dispatch";
import { MAIN_TOWNS, sameTown } from "@shared/match";
import type { Location, NeedsTown, TownOption } from "@shared/types";
import { Button } from "@/registry/components/button/button";
import { Input } from "@/registry/components/input/input";
import {
  EntityPicker,
  type EntityGroup,
  type RemoteOptions,
} from "~/components/ops/EntityPicker";
import { ApiError } from "~/lib/api";
import {
  businessAddress,
  fullPlaceSearch,
  useCreateLocation,
  useLocations,
  usePlaceSuggestions,
  useResolveAddress,
  useTownSearch,
} from "~/lib/queries";

/**
 * Required whenever Google address suggestions are shown without a Google map (Places API policies): the exact text
 * "Google Maps", 12–16px, Roboto/sans-serif 400, grey #5E5E5E (white on dark), never translated or wrapped, in the
 * same box as the results. The official Google Maps logo can replace the text later; it must not be modified.
 */
export function GoogleMapsAttribution() {
  return (
    <span
      translate="no"
      className="font-['Roboto',sans-serif] text-[12px] font-normal whitespace-nowrap text-[#5E5E5E] not-italic dark:text-white"
    >
      Google Maps
    </span>
  );
}

/** The value once it has stopped changing for `ms`, so address search runs after a pause in typing, not per key. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

const newSession = () => crypto.randomUUID();

/** An address Google found but the map can't place; the person pins it at a nearby town instead. */
export type Unplaced = NeedsTown & { placeId: string | null };

/** The "can't place it, pick a town" answer from /api/places/resolve, or null for any other failure. */
export function unplacedFrom(
  err: unknown,
  placeId: string | null,
): Unplaced | null {
  if (!(err instanceof ApiError) || err.status !== 422) return null;
  const body = err.body as Partial<NeedsTown> | undefined;
  return body?.needsTown && body.address
    ? { ...(body as NeedsTown), placeId }
    : null;
}

/**
 * Shown under a place field when the picked address can't be placed on the map (a rural address OpenStreetMap
 * doesn't know). The full address is kept; the pin goes at the town the person picks, marked approximate.
 */
export function TownFallback({
  unplaced,
  onPlaced,
  onCancel,
}: {
  unplaced: Unplaced;
  onPlaced: (loc: Location) => void;
  onCancel: () => void;
}) {
  const nearby = unplaced.nearby ?? [];
  // With nearby towns to offer, start from those; otherwise from the town Google gave (which the map may not know).
  const [q, setQ] = useState(nearby.length ? "" : (unplaced.city ?? ""));
  const typed = useDebounced(q, 250);
  const search = useTownSearch(typed, unplaced.region);
  const createLocation = useCreateLocation();
  const street = unplaced.address.split(",")[0]?.trim() || unplaced.address;
  const pick = (t: TownOption) =>
    createLocation.mutate(
      {
        label: null,
        address: unplaced.address,
        city: t.name,
        region: t.region || unplaced.region || "",
        country: t.country,
        lat: t.lat,
        lon: t.lon,
        placeId: unplaced.placeId,
        precision: "city",
        source: "town",
      },
      {
        onSuccess: onPlaced,
        onError: (err) =>
          toast.error("Couldn’t save the place", { description: err.message }),
      },
    );
  const searching = q.trim().length >= 2;
  const towns = searching ? (search.data ?? []) : [];
  const settled = !search.isFetching && typed === q;
  const nothingFound = searching && settled && !search.error && !towns.length;
  const mainTowns = (unplaced.region ? MAIN_TOWNS[unplaced.region] : undefined)?.filter(
    (name) => !sameTown(name, q),
  );
  const townButton = (t: TownOption) => (
    <button
      key={`${t.name}|${t.region}|${t.lat}`}
      type="button"
      disabled={createLocation.isPending}
      onClick={() => pick(t)}
      className="flex items-start gap-2 rounded-control px-2 py-1.5 text-left hover:bg-surface focus-visible:bg-surface disabled:opacity-60"
    >
      <MapPin className="mt-0.5 size-3.5 shrink-0 text-fg-3" aria-hidden />
      <span>
        <span className="text-fg">
          {t.name}, {t.region || t.country}
        </span>
        {t.area && (
          <span className="block text-[12px] text-fg-3">{t.area}</span>
        )}
      </span>
    </button>
  );
  return (
    <div
      className="mt-2 grid gap-2 rounded-control bg-muted p-3 text-[13px] text-fg-2"
      role="group"
      aria-label="Pin at a nearby town"
    >
      <p>
        We couldn’t find <strong className="text-fg">{street}</strong> on the
        map. Pick the nearest town and we’ll pin it there. The full address is
        kept.
      </p>
      {!searching && nearby.length > 0 && (
        <div className="grid gap-1">
          <span className="text-[12.5px] font-medium text-fg">
            Towns near this address
          </span>
          {nearby.map(townButton)}
        </div>
      )}
      <Input
        label={nearby.length ? "Or type a town" : "Nearest town"}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Type a town…"
        autoComplete="off"
      />
      <div className="grid gap-1" aria-live="polite">
        {searching && search.isFetching && !towns.length && (
          <span className="inline-flex items-center gap-1 text-[12.5px]">
            <Loader2 className="size-3 animate-spin" aria-hidden /> Looking for
            towns…
          </span>
        )}
        {searching && search.error && (
          <span className="text-[12.5px] text-error">
            {search.error.message}
          </span>
        )}
        {nothingFound && (
          <span className="text-[12.5px]">
            No town called <strong className="text-fg">{q.trim()}</strong> on
            the map.
          </span>
        )}
        {towns.map(townButton)}
      </div>
      {(nothingFound || (searching && search.error) || (!searching && !nearby.length)) && (
        <div className="grid gap-1.5">
          <span className="text-[12.5px]">
            {mainTowns?.length
              ? "Try a bigger town nearby:"
              : "Try the nearest bigger town or city."}
          </span>
          {!!mainTowns?.length && (
            <div className="flex flex-wrap gap-1.5">
              {mainTowns.map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => setQ(name)}
                  className="rounded-full border border-line-strong px-2.5 py-0.5 text-[12px] text-fg-2 hover:border-accent hover:text-accent"
                >
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      <div>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Every saved place (the customer's first), plus places picked in this session, by id. */
export function usePlaces(customerId?: string | null) {
  const locations = useLocations(customerId ?? undefined);
  const [known, setKnown] = useState<Record<string, Location>>({});
  const all = [
    ...(locations.data?.customer ?? []),
    ...(locations.data?.all ?? []),
  ];
  const placeOf = (id: string | null | undefined) =>
    id ? (all.find((l) => l.id === id) ?? known[id] ?? null) : null;
  return {
    locations,
    placeOf,
    remember: (l: Location) => setKnown((k) => ({ ...k, [l.id]: l })),
  };
}

/**
 * Address search for a place field (orders and dispatches): street addresses and towns can be picked; a business
 * ("Costco Winnipeg") puts its street address in the search box, and the person picks that.
 */
export function useAddressSearch(
  session: string,
  renewSession: () => void,
  onPick: (a: {
    placeId: string;
    text: string;
    label: string;
    kind: "address" | "town";
  }) => void,
): RemoteOptions {
  // Which picked place ids are towns, from the suggestions last shown.
  const towns = useRef(new Set<string>());
  // Full search results already come with their address, so picking one needs no second lookup.
  const addresses = useRef(new Map<string, string>());
  return {
    heading: "Addresses and towns",
    useOptions: function useAddressOptions(query) {
      const q = useDebounced(query, 250);
      const r = usePlaceSuggestions(q, session);
      const options = (r.data ?? []).map((a) => {
        if (a.kind === "town") towns.current.add(a.placeId);
        return {
          value: a.placeId,
          label: a.main,
          sub: a.secondary,
          keywords: [a.text],
          refine: a.kind === "business",
        };
      });
      const error = r.error
        ? r.error instanceof Error
          ? r.error.message
          : "Address search isn’t available right now."
        : null;
      return { options, loading: r.isFetching || q !== query, error };
    },
    onPick: (o) =>
      onPick({
        placeId: o.value,
        text: o.keywords?.[0] ?? `${o.label}, ${o.sub ?? ""}`,
        label: o.sub ? `${o.label}, ${o.sub.split(",")[0]}` : o.label,
        kind: towns.current.has(o.value) ? "town" : "address",
      }),
    refine: {
      heading: "Businesses (pick one to get its address)",
      busy: "Finding its street address…",
      search: async (o) => {
        const known = addresses.current.get(o.value);
        if (known) return known;
        const address = await businessAddress(o.value, session);
        renewSession(); // looking up the address ended Google's billing session
        return address;
      },
    },
    more: {
      label: (q) => `Search Google for “${q}”`,
      heading: "Google results (pick one)",
      busy: "Searching Google…",
      empty: "Google found nothing for this. Try the street and city.",
      search: async (q) =>
        (await fullPlaceSearch(q)).map((a) => {
          if (a.searchFor) addresses.current.set(a.placeId, a.searchFor);
          return { value: a.placeId, label: a.main, sub: a.secondary, refine: true };
        }),
    },
    footer: <GoogleMapsAttribution />,
  };
}

export function PlacePicker({
  id,
  value,
  onChange,
  places,
  customerName,
  invalid,
  placeholder = "Type an address, town or business…",
  onPendingChange,
  extraGroups = [],
}: {
  id?: string;
  value: string | null;
  onChange: (id: string) => void;
  places: ReturnType<typeof usePlaces>;
  customerName?: string;
  invalid?: boolean;
  placeholder?: string;
  onPendingChange?: (pending: boolean) => void;
  /** Groups shown above the saved places (e.g. the order's own stops). */
  extraGroups?: EntityGroup[];
}) {
  const resolve = useResolveAddress();
  const createLocation = useCreateLocation();
  const [session, setSession] = useState(newSession);
  const [pending, setPending] = useState<{
    label: string;
    token: number;
  } | null>(null);
  const [unplaced, setUnplaced] = useState<Unplaced | null>(null);
  const token = useRef(0);
  const pendingCb = useRef(onPendingChange);
  pendingCb.current = onPendingChange;
  useEffect(() => pendingCb.current?.(!!pending), [pending]);

  const option = (l: Location) => ({
    value: l.id,
    label: placeName(l),
    sub: l.address,
    keywords: [l.city, l.region, l.label ?? ""],
  });
  const groups: EntityGroup[] = [
    ...extraGroups,
    {
      heading: customerName ? `Used by ${customerName}` : "Places",
      options: (places.locations.data?.customer ?? []).map(option),
    },
    {
      heading: "All places",
      options: (places.locations.data?.all ?? []).map(option),
    },
  ];

  const pick: Parameters<typeof useAddressSearch>[2] = ({ placeId, text, label, kind }) => {
    const t = ++token.current;
    const searchSession = session; // the search this pick ends; Google bills it as one session if the pin needs Google
    setPending({ label, token: t });
    setUnplaced(null);
    setSession(newSession());
    void (async () => {
      try {
        const resolved = await resolve.mutateAsync({ placeId, text, session: searchSession, kind });
        if (token.current !== t) return;
        const loc = await createLocation.mutateAsync({
          ...resolved,
          placeId: resolved.placeId,
          label: null,
        });
        if (token.current !== t) return;
        places.remember(loc);
        onChange(loc.id);
      } catch (err) {
        if (token.current !== t) return;
        const u = unplacedFrom(err, placeId);
        if (u) setUnplaced(u);
        else
          toast.error("Couldn’t place that address on the map", {
            description:
              err instanceof Error
                ? err.message
                : "Pick it again, or try a nearby street.",
          });
      } finally {
        setPending((p) => (p?.token === t ? null : p));
      }
    })();
  };

  const remote = useAddressSearch(session, () => setSession(newSession()), pick);

  const place = places.placeOf(value);
  return (
    <>
      <EntityPicker
        id={id}
        value={value}
        selectedLabel={pending?.label ?? (place ? placeName(place) : undefined)}
        groups={groups}
        placeholder={placeholder}
        invalid={invalid}
        onChange={(v) => {
          token.current++; // a saved place cancels an address still being placed
          setPending(null);
          setUnplaced(null);
          onChange(v);
        }}
        remote={remote}
      />
      {unplaced && (
        <TownFallback
          unplaced={unplaced}
          onCancel={() => setUnplaced(null)}
          onPlaced={(loc) => {
            setUnplaced(null);
            places.remember(loc);
            onChange(loc.id);
          }}
        />
      )}
    </>
  );
}

/** The note under a place field: the address, how exact the pin is, or "putting it on the map". */
export function placeNote(place: Location | null, pending: boolean): ReactNode {
  if (pending)
    return (
      <span className="inline-flex items-center gap-1">
        <Loader2 className="size-3 animate-spin" aria-hidden /> Putting it on
        the map…
      </span>
    );
  if (!place) return undefined;
  // A pin at the nearest town (the address's own town isn't on the map) says which town, so nobody reads it as wrong.
  const atOtherTown =
    place.precision === "city" &&
    !place.address.split(",").some((part) => sameTown(part, place.city));
  const pin = atOtherTown
    ? ` · map pin at ${place.city}, the nearest town; distance is approximate`
    : place.precision === "city"
      ? " · map pin at the city centre, distance is approximate"
      : place.precision === "street"
        ? " · map pin on the street"
        : "";
  return `${place.address}${pin}`;
}
