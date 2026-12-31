// The driver sheet as a real PDF file. Loaded on demand from FuelDriverSheet, so react-pdf stays out of the main bundle.
import { Document, Font, Page, Path, StyleSheet, Svg, Text, View, pdf } from '@react-pdf/renderer'
import inter400 from '@fontsource/inter/files/inter-latin-400-normal.woff?url'
import inter600 from '@fontsource/inter/files/inter-latin-600-normal.woff?url'
import inter700 from '@fontsource/inter/files/inter-latin-700-normal.woff?url'
import inter800 from '@fontsource/inter/files/inter-latin-800-normal.woff?url'
import type { ReactNode } from 'react'
import type { DriverPdf, DriverPdfGroup, DriverPdfStop } from '@shared/fuelPrices'

Font.register({
  family: 'Inter',
  fonts: [
    { src: inter400, fontWeight: 400 },
    { src: inter600, fontWeight: 600 },
    { src: inter700, fontWeight: 700 },
    { src: inter800, fontWeight: 800 },
  ],
})
// Station names are single words often enough; never hyphenate them.
Font.registerHyphenationCallback((word) => [word])

const INK = '#111827'
const INK_2 = '#4b5563'
const INK_3 = '#6b7280'
const LINE = '#e5e7eb'
const GO = '#15803d'
const GO_BG = '#effaf3'
const AVOID = '#b91c1c'
const AVOID_BG = '#fdf1f1'

const s = StyleSheet.create({
  page: { paddingTop: 36, paddingBottom: 54, paddingHorizontal: 40, fontFamily: 'Inter', fontSize: 10, color: INK },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingBottom: 8, borderBottomWidth: 1.5, borderBottomColor: INK },
  title: { fontSize: 15, fontWeight: 800, textTransform: 'uppercase', letterSpacing: 0.2 },
  when: { alignItems: 'flex-end' },
  whenProduct: { fontSize: 10.5, fontWeight: 700 },
  whenDate: { fontSize: 9, fontWeight: 600, color: INK_2 },
  body: { marginTop: 14 },
  pair: { flexDirection: 'row', marginBottom: 12 },
  col: { flex: 1 },
  colGap: { width: 20 },
  heading: { marginBottom: 4, fontSize: 8.5, fontWeight: 800, letterSpacing: 0.7, textTransform: 'uppercase', color: INK_2 },
  list: { borderTopWidth: 0.75, borderTopColor: LINE },
  row: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4.5, paddingHorizontal: 6, borderBottomWidth: 0.75, borderBottomColor: LINE },
  firstRow: { backgroundColor: GO_BG, borderLeftWidth: 3, borderLeftColor: GO },
  avoidRow: { marginTop: 4, backgroundColor: AVOID_BG, borderLeftWidth: 3, borderLeftColor: AVOID, borderBottomWidth: 0 },
  rank: { width: 16, height: 16, marginRight: 7, borderRadius: 8, borderWidth: 1.1, borderColor: '#c9ced6', alignItems: 'center', justifyContent: 'center' },
  rankFirst: { backgroundColor: GO, borderColor: GO },
  rankText: { fontSize: 8.5, fontWeight: 800, color: INK_2 },
  rankTextFirst: { color: '#ffffff' },
  cross: { width: 16, marginRight: 7, alignItems: 'center' },
  place: { flex: 1 },
  nameLine: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap' },
  name: { fontSize: 10.5, fontWeight: 600 },
  nameFirst: { fontSize: 12, fontWeight: 800 },
  here: { marginLeft: 5, paddingVertical: 1, paddingHorizontal: 4, borderRadius: 3, backgroundColor: GO, color: '#ffffff', fontSize: 6.5, fontWeight: 800, letterSpacing: 0.4 },
  dont: { fontSize: 7, fontWeight: 800, letterSpacing: 0.5, color: AVOID },
  city: { fontSize: 8, color: INK_3 },
  price: { marginLeft: 8, fontSize: 10.5, fontWeight: 600 },
  priceFirst: { fontSize: 12, fontWeight: 800, color: GO },
  priceAvoid: { color: AVOID },
  rule: { marginTop: 6, paddingVertical: 6, paddingHorizontal: 9, borderWidth: 0.75, borderColor: LINE, borderRadius: 4, fontSize: 8.5, color: INK_2 },
  bold: { fontWeight: 700, color: INK },
  footer: { position: 'absolute', left: 40, right: 40, bottom: 26, flexDirection: 'row', justifyContent: 'space-between', paddingTop: 5, borderTopWidth: 0.75, borderTopColor: LINE, fontSize: 7.5, color: INK_3 },
})

/** A province longer than this is cut into pieces, so every piece fits on one page (18 Avoid rows, the tallest, are about
 *  630pt of the 640pt body) and its name heads each page it is on. */
const ROWS_PER_PIECE = 18

type PieceRow = { kind: 'choice'; stop: DriverPdfStop; rank: number } | { kind: 'avoid'; stop: DriverPdfStop }

interface Piece {
  heading: string
  rows: PieceRow[]
}

function pieces(groups: DriverPdfGroup[]): Piece[] {
  return groups.flatMap((group) => {
    const rows: PieceRow[] = [
      ...group.choices.map((stop, i) => ({ kind: 'choice' as const, stop, rank: i + 1 })),
      ...group.avoid.map((stop) => ({ kind: 'avoid' as const, stop })),
    ]
    const out: Piece[] = []
    for (let i = 0; i < rows.length; i += ROWS_PER_PIECE) {
      out.push({ heading: i === 0 ? group.heading : `${group.heading} (continued)`, rows: rows.slice(i, i + ROWS_PER_PIECE) })
    }
    return out
  })
}

function Cross() {
  return (
    <Svg viewBox="0 0 24 24" width={11} height={11}>
      <Path d="M6.5 6.5l11 11M17.5 6.5l-11 11" stroke={AVOID} strokeWidth={3.2} strokeLinecap="round" fill="none" />
    </Svg>
  )
}

function Choice({ stop, rank }: { stop: DriverPdfStop; rank: number }) {
  const first = rank === 1
  return (
    <View style={[s.row, first ? s.firstRow : {}]} wrap={false}>
      <View style={[s.rank, first ? s.rankFirst : {}]}>
        <Text style={[s.rankText, first ? s.rankTextFirst : {}]}>{rank}</Text>
      </View>
      <View style={s.place}>
        <View style={s.nameLine}>
          <Text style={first ? s.nameFirst : s.name}>{stop.name}</Text>
          {first && <Text style={s.here}>FUEL HERE</Text>}
        </View>
        {stop.city && <Text style={s.city}>{stop.city}</Text>}
      </View>
      <Text style={[s.price, first ? s.priceFirst : {}]}>{stop.price}</Text>
    </View>
  )
}

function Avoid({ stop }: { stop: DriverPdfStop }) {
  return (
    <View style={[s.row, s.avoidRow]} wrap={false}>
      <View style={s.cross}>
        <Cross />
      </View>
      <View style={s.place}>
        <Text style={s.dont}>DON’T FUEL HERE</Text>
        <Text style={s.name}>{stop.name}</Text>
        {stop.city && <Text style={s.city}>{stop.city}</Text>}
      </View>
      <Text style={[s.price, s.priceAvoid]}>{stop.price}</Text>
    </View>
  )
}

function Group({ piece }: { piece: Piece }) {
  return (
    <View>
      <Text style={s.heading}>{piece.heading}</Text>
      <View style={s.list}>
        {piece.rows.map((row, i) =>
          row.kind === 'choice' ? <Choice key={i} stop={row.stop} rank={row.rank} /> : <Avoid key={i} stop={row.stop} />,
        )}
      </View>
    </View>
  )
}

/** Two provinces (or pieces of a long one) side by side, each pair kept whole on one page. */
function Groups({ groups }: { groups: DriverPdfGroup[] }) {
  const list = pieces(groups)
  const out: ReactNode[] = []
  let i = 0
  while (i < list.length) {
    const a = list[i]!
    const b = list[i + 1]
    out.push(
      <View key={i} style={s.pair} wrap={false}>
        <View style={s.col}>
          <Group piece={a} />
        </View>
        <View style={s.colGap} />
        <View style={s.col}>{b && <Group piece={b} />}</View>
      </View>,
    )
    i += b ? 2 : 1
  }
  return <>{out}</>
}

function shortDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function longDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

function DriverSheetDocument({ sheet, madeAt }: { sheet: DriverPdf; madeAt: Date }) {
  const made = madeAt.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' })
  const footer = ['Example Transport', sheet.network, sheet.asOf ? `prices as of ${longDate(sheet.asOf)}` : null, `made ${made}`].filter(Boolean).join(' · ')
  return (
    <Document title={`Where to fuel — ${sheet.product}${sheet.asOf ? ` — ${sheet.asOf}` : ''}`} author="Example Transport">
      <Page size="LETTER" style={s.page}>
        <View style={s.header}>
          <Text style={s.title}>Where to fuel</Text>
          <View style={s.when}>
            <Text style={s.whenProduct}>{sheet.network === 'Petro-Pass US' ? `${sheet.product} · US` : sheet.product}</Text>
            {sheet.asOf && <Text style={s.whenDate}>{shortDate(sheet.asOf)}</Text>}
          </View>
        </View>
        <View style={s.body}>
          <Groups groups={sheet.groups} />
          <Text style={s.rule} wrap={false}>
            <Text style={s.bold}>Fuel at 1 if you can.</Text> If it’s out of your way, go down the list: 2, then 3, and so on.{' '}
            <Text style={s.bold}>Never fuel at a red DON’T FUEL HERE stop</Text>: it costs {sheet.avoidGap} or more than 1 in that {sheet.place}.
          </Text>
        </View>
        <View style={s.footer} fixed>
          <Text>{footer}</Text>
          <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
        </View>
      </Page>
    </Document>
  )
}

export function driverPdfFileName(sheet: DriverPdf, today: string): string {
  const product = sheet.product.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'fuel'
  return `where-to-fuel-${product}-${sheet.asOf ?? today}.pdf`
}

export async function downloadDriverPdf(sheet: DriverPdf): Promise<void> {
  const madeAt = new Date()
  const blob = await pdf(<DriverSheetDocument sheet={sheet} madeAt={madeAt} />).toBlob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = driverPdfFileName(sheet, madeAt.toLocaleDateString('en-CA'))
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}
