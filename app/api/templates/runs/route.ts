import { FieldValue } from 'firebase-admin/firestore'
import { isAllowedCollection, templatesRef, verifyEmail } from '../_lib'

const PAST_RUNS_LIMIT = 20 // keep only the most recent 20 runs, this also aligns with our daily tests per day
const isRunSource = (s: unknown): s is 'prolific' | 'competition' => s === 'prolific' || s === 'competition'

export async function GET(req: Request) {
  const email = await verifyEmail(req)
  if (!email) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const params = new URL(req.url).searchParams
  const collection = params.get('collection')
  const source = params.get('source')
  if (!isAllowedCollection(collection)) return Response.json({ error: 'invalid collection' }, { status: 400 })
  if (!isRunSource(source)) return Response.json({ error: 'invalid source' }, { status: 400 })

  const templates = await templatesRef(email, collection).get()
  const runsByTemplate = await Promise.all(templates.docs.map(async t => {
    const snap = await t.ref.collection('runs').orderBy('createdAt', 'desc').get()
    return snap.docs.filter(d => (d.data().source ?? 'prolific') === source).map(d => ({
      id: d.id,
      mediatorId: t.id,
      mediatorName: t.data().name as string,
      detection: d.data().detection as number,
      movement: d.data().movement as number,
      constructiveness: d.data().constructiveness as number,
      createdAt: d.data().createdAt?.toDate?.()?.toISOString() ?? null,
      content: (d.data().content as string | undefined) ?? null,
    }))
  }))
  const runs = runsByTemplate.flat().sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).slice(0, PAST_RUNS_LIMIT)

  return Response.json({ runs })
}

export async function POST(req: Request) {
  const email = await verifyEmail(req)
  if (!email) return Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { collection, id, experimentId, content, source, detection, movement, flagged, total, constructiveness } = await req.json().catch(() => ({})) as {
    collection?: string; id?: string; experimentId?: string; content?: string; source?: string; detection?: number; movement?: number; flagged?: number; total?: number; constructiveness?: number
  }
  if (!isAllowedCollection(collection)) return Response.json({ error: 'invalid collection' }, { status: 400 })
  if (!isRunSource(source)) return Response.json({ error: 'invalid source' }, { status: 400 })
  if (!id) return Response.json({ error: 'id is required' }, { status: 400 })
  if (!(Number.isFinite(detection) && Number.isFinite(movement)) && !Number.isFinite(constructiveness)) {
    return Response.json({ error: 'scores are required' }, { status: 400 })
  }

  const docRef = templatesRef(email, collection).doc(id)
  if (!(await docRef.get()).exists) return Response.json({ error: 'Not found' }, { status: 404 })

  const runRef = await docRef.collection('runs').add({
    experimentId: experimentId ?? null,
    content: content ?? null,
    source,
    detection: detection ?? null,
    movement: movement ?? null,
    flagged: flagged ?? null,
    total: total ?? null,
    constructiveness: constructiveness ?? null,
    createdAt: FieldValue.serverTimestamp(),
  })

  const templates = await templatesRef(email, collection).get()
  const allRuns = (await Promise.all(templates.docs.map(t => t.ref.collection('runs').get()))).flatMap(s => s.docs)
  const oldRuns = allRuns.filter(d => (d.data().source ?? 'prolific') === source).sort((a, b) => b.data().createdAt.toMillis() - a.data().createdAt.toMillis()).slice(PAST_RUNS_LIMIT)
  await Promise.all(oldRuns.map(d => d.ref.delete()))

  return Response.json({ id: runRef.id }, { status: 201 })
}
