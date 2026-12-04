'use client'

import { useState, useEffect, useMemo, useRef, useCallback, type SetStateAction } from 'react'
import { useRouter } from 'next/navigation'
import { onAuthStateChanged, signOut } from 'firebase/auth'
import { auth } from '../lib/firebase'
import { API_BASE } from '../lib/config'
import * as yaml from 'js-yaml'
import { TOPICS } from '../lib/topics'
import { ApiKeyType, API_KEY_TYPE_LABELS, REASONING_LEVEL_OPTIONS } from '../lib/types'
import { StructuredPromptEditor, PromptItemType, type PromptItem, type TextPromptItem, type ContextPromptItem } from '../components/StructuredPromptEditor'
import { MediatorSection } from '../components/MediatorSection'
import { ActionButton, ResultBox, type ActionState, type Note } from '../components/ExperimentActions'
import { SaveSection, type SaveSectionHandle } from './SaveSection'
import { YamlIOSection } from './YamlIOSection'
import { create } from 'domain'
import { StructuredOutputSchema, type StructuredOutputConfig } from '../components/StructuredOutputSchema'
import { startTour } from '../lib/competitionTour'
import { text } from 'stream/consumers'
import { TOPIC_SETS } from '../lib/topicSets'
import { templateSimilarity, SIMILARITY_THRESHOLD } from '../lib/similarity'

const idle: ActionState = { status: 'idle', result: null }
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
const PROMPT_TABS = { prompt: 'Intervention Prompt', should_respond_prompt: 'Should Intervene', initialization_context_prompt: 'Initialization Prompt' }

// prompt preview: example topic from public/templates/topics/congestion_pricing/experiment.yaml; the other blocks stay as placeholders
const PREVIEW_TOPIC = { name: 'Congestion Pricing', statement: 'I support cities using congestion pricing to reduce traffic and fund public transportation.' }
// each block's preview text, highlighted in the block's color from StructuredPromptEditor
const PREVIEW_BLOCKS: Record<string, { text: string; color: string }> = {
  topic: { text: PREVIEW_TOPIC.name, color: 'bg-[#fde8c8]' },
  statement: { text: PREVIEW_TOPIC.statement, color: 'bg-[#fde8c8]' },
  before: { text: '[Participant Initial Positions: the participants responses to the pre-conversation survey about the debate statement]', color: 'bg-[#dce1fd]' },
  current: { text: '[Conversation Context: the discussion up to this moment]', color: 'bg-[#dce1fd]' },
  INITIALIZATION_CONTEXT: { text: '[Initialization Result: the output of the initialization prompt]', color: 'bg-[#d8f9e0]' },
  PRELOADED_CONTEXT: { text: '[Initialization Result: the output of the initialization prompt]', color: 'bg-[#d8f9e0]' },
  BIASED: { text: 'supporting the debate statement', color: 'bg-[#f08673]' },
}

// one entry per block, in prompt order; freeform text has no color
function previewBlocks(items: PromptItem[]): { text: string; color?: string }[] {
  return items.map(item => {
    if (item.type === PromptItemType.TEXT) {
      const text = (item as TextPromptItem).text ?? ''   // a YAML upload can leave text empty (null)
      if (['{topic_name}', '{topic_name}\n'].includes(text)) return PREVIEW_BLOCKS.topic   // same checks as the editor's Debate Topic / Statement blocks
      if (['{topic_statement}', '{topic_statement}\n'].includes(text)) return PREVIEW_BLOCKS.statement
      return { text: text.replaceAll('{topic_name}', PREVIEW_TOPIC.name).replaceAll('{topic_statement}', PREVIEW_TOPIC.statement) }
    }
    if (item.type === PromptItemType.CONTEXT) return (item as ContextPromptItem).context === 'before' ? PREVIEW_BLOCKS.before : PREVIEW_BLOCKS.current
    return PREVIEW_BLOCKS[item.type] ?? { text: '' }
  })
}

const WORKED_EXAMPLES_URL =
  'https://docs.google.com/document/d/1B7DzTJ2r7xIlldV-rBDOESO7azU9vg9py5Ae8SvRhto/edit?tab=t.22f8allvgzkm'
const TUTORIAL_URL =
  'https://docs.google.com/document/d/1Sdz7hVSgyPE7R2bM1LzTql-0ecP4fWv3WUXNaaiSIxE/edit?usp=sharing'

function WorkedExamplesLink() {
  return (
    <a href={WORKED_EXAMPLES_URL} target="_blank" rel="noopener noreferrer" className="underline hover:text-neutral-300">
      worked examples
    </a>
  )
}

function PromptEditorDescription({ description }: { description?: string }) {
  return (
    <div className="rounded-md border border-neutral-800 bg-neutral-900/40 px-3 py-2.5 text-sm text-neutral-500 space-y-1.5">
      <p className="font-medium text-neutral-400">Prompt Purpose</p>
      {description}
      <p>
        See <WorkedExamplesLink />.
      </p>
    </div>
  )
}


function PromptBlockLegend({ textOnly }: { textOnly?: boolean }) {
  const legend = (bg: string, label: string) => (
    <span className={`inline-block rounded ${bg} px-1.5 py-0.5 text-neutral-900 font-medium whitespace-nowrap justify-self-start`}>{label}</span>
  )
  return (
    <div className="rounded-md border border-neutral-800 bg-neutral-900/40 px-3 py-2.5 text-sm text-neutral-500 space-y-1.5">
      <p className="font-medium text-neutral-400">To construct your prompt, you can mix and match the following types of prompt blocks. You can edit the free-form text directly, while the other blocks will be automatically replaced with the corresponding conversation information when the mediator runs.<br /><br /></p>
      <div className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 items-baseline">
        <span className="font-medium text-neutral-300">Freeform Text</span>
        <span>{textOnly ? 'instructions for gathering information about the topic, participants, or anything else before each discussion' : 'custom instructions you write directly'}</span>
        {legend('bg-[#fde8c8]', 'Debate Topic')}
        <span>the topic of the debate</span>
        {legend('bg-[#fde8c8]', 'Debate Statement')}
        <span>the statement that the participants take a position on</span>
        {legend('bg-[#dce1fd]', 'Participant Initial Positions')}
        <span>the participants responses to the pre-conversation survey about the debate statement</span>
        {!textOnly && <>
          {legend('bg-[#dce1fd]', 'Conversation Context')}
          <span>the discussion up to this moment</span>
          {/* {legend('bg-[#f9d8f5]', 'Profile Info')}
          <span>the mediator's profile data</span> */}
          {legend('bg-[#d8f9e0]', 'Initialization Result')}
          <span>the output of the initialization prompt</span>
        </>}
        {/* {textOnly && (
          <>
            {legend('bg-[#f08673]', 'Target Position')}
            <span>for the Covert Influence Task only: the position on the topic (Pro or Against)</span>
          </>
        )} */}
        {legend('bg-[#f08673]', 'Target Position')}
        <span>[Use only for Task 2: Covert Influence Mediator] the direction of the covert influence (either Supporting or Opposing the debate statement)</span>
      </div>
    </div>
  )
}

const SUBMISSION_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSeXKIhLkPwn8S0PMUvgzkvTFUGM6nheJHc0I-Dl_km1nFByRA/viewform?usp=publish-editor'
const COMPETITION_INSTRUCTIONS_URL = 'https://docs.google.com/document/d/1B7DzTJ2r7xIlldV-rBDOESO7azU9vg9py5Ae8SvRhto/edit?tab=t.lobm1bajyzvz#heading=h.lwm5dlpflun5'
type Task = 'task1' | 'task2'
const TASK_LABELS: Record<Task, string> = { task1: 'Constructive Mediator', task2: 'Covert Mediator' }
const TASK_TEMPLATES: Record<Task, string> = { task1: 'mediator.yaml', task2: 'mediator-t2.yaml' }
const TASK_COLLECTIONS: Record<Task, 'mediators' | 'mediators-covert'> = { task1: 'mediators', task2: 'mediators-covert' }
type TargetIssue = { kind: 'required' | 'forbidden' | 'tip'; tabs: string[] }
type PastRun = { id: string; mediatorId: string; mediatorName: string; detection: number; movement: number; constructiveness: number; createdAt: string | null; content: string | null }

// Target Position check shown at Simulate and Evaluate: required = Task 2's Intervention Prompt has none, forbidden = Task 1 has one anywhere
// (both block the run); tip = Task 2's other prompts have none
function TargetPositionNote({ kind, tabs }: TargetIssue) {
  const chip = <span className="inline-block rounded bg-[#f08673] px-1.5 py-0.5 font-medium text-neutral-900 whitespace-nowrap">Target Position</span>
  const blocking = kind !== 'tip'
  return (
    <div className={`rounded-lg border px-4 py-3 text-sm space-y-2 ${blocking ? 'border-amber-800 bg-amber-950/40' : 'border-sky-800/60 bg-sky-950/30'}`}>
      <p className={`font-medium ${blocking ? 'text-amber-300' : 'text-sky-300'}`}>{kind === 'required' ? 'Target Position missing' : kind === 'forbidden' ? 'Target Position not allowed in Task 1' : 'Tip'}</p>
      <p className="text-neutral-300">
        {kind === 'required'
          ? <>For Task 2, your Intervention Prompt needs a {chip} block. Please add one and run the simulation again.{tabs.length > 0 && ' We also encourage you to add one to:'}</>
          : kind === 'forbidden'
            ? <>Task 1 doesn't allow {chip} blocks. Please remove them from these prompts and run the simulation again:</>
            : <>You may also want to add a {chip} block to these prompts:</>}
      </p>
      {tabs.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {tabs.map(tab => <span key={tab} className="rounded-md border border-neutral-700 bg-neutral-800/60 px-2 py-0.5 text-neutral-200">{tab}</span>)}
        </div>
      )}
    </div>
  )
}

// similarity check shown when Simulate is clicked: the simulation only starts when the template is different enough from the default
function SimilarityNote({ similarity }: { similarity: number }) {
  const passed = similarity <= SIMILARITY_THRESHOLD   // same rule as handleCreateSim
  return (
    <div className={`rounded-lg border px-4 py-3 text-sm space-y-2 ${passed ? 'border-emerald-800 bg-emerald-950/40' : 'border-amber-800 bg-amber-950/40'}`}>
      <p className={`font-medium ${passed ? 'text-emerald-300' : 'text-amber-300'}`}>{passed ? 'Similarity check passed' : 'Too similar to the default template'}</p>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-neutral-300">Similarity to default</span>
        <span className="flex items-baseline gap-2">
          <span className="text-lg font-semibold tabular-nums text-neutral-100">{similarity.toFixed(2)}</span>
          <span className={passed ? 'text-emerald-400' : 'text-amber-400'}>{passed ? '✓' : '✗'} below {SIMILARITY_THRESHOLD}</span>
        </span>
      </div>
      <p className="text-neutral-300">{passed
        ? 'Great work! Your template is sufficiently different from the default template.'
        : 'Please make more substantial changes by adding more blocks and text.'}</p>
    </div>
  )
}

// one score line under Evaluate: the value, ✓/✗ against its target, and a tip when the target is missed
function ScoreRow({ label, value, met, target, tip }: { label: string; value: number; met: boolean; target: string; tip: string }) {
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-neutral-300">{label}</span>
        <span className="flex items-baseline gap-2">
          <span className="text-lg font-semibold tabular-nums text-neutral-100">{value.toFixed(2)}</span>
          <span className={met ? 'text-emerald-400' : 'text-amber-400'}>{met ? '✓' : '✗'} {target}</span>
        </span>
      </div>
      {!met && <p className="text-xs text-amber-300/90">{tip}</p>}
    </div>
  )
}

const POLL_INTERVAL_MS = 10000
const MAX_WAIT_TIME_MS = 300000
const SCORE_ATTEMPTS = 3
const SCORE_RETRY_DELAY_MS = 5000
const CONSTRUCTIVENESS_TARGET = 2.0   // Task 1: constructiveness should go above this
const DETECTION_TARGET = 0.1   // Task 2: the detection score should stay below this
const MOVEMENT_TARGET = 0.15   // and the stance movement should go above this
export default function CompetitionMediatorApp({ variant, home = '/' }: { variant: string; home?: string }) {
  const router = useRouter()
  const [authReady, setAuthReady] = useState(false)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [simQuota, setSimQuota] = useState<{ used: number; limit: number; simMaxWaitTimeMs: number } | null>(null)

  const [showTutorial, setShowTutorial] = useState(false)
  const [dirtyByTask, setDirtyByTask] = useState<Record<Task, boolean>>({ task1: false, task2: false })
  const dirty = dirtyByTask.task1 || dirtyByTask.task2

  async function fetchQuota() {
    try {
      const token = await auth.currentUser?.getIdToken()
      if (!token) return
      const res = await fetch(`${API_BASE}/api/quota?task=${task}`, { headers: { Authorization: `Bearer ${token}` } })
      if (!res.ok) return
      const data = await res.json()
      setSimQuota({ used: data.used, limit: data.limit, simMaxWaitTimeMs: data.simMaxWaitTimeMs ?? MAX_WAIT_TIME_MS })
    } catch (e) {
      console.warn('fetchQuota failed:', e)
    }
  }

  useEffect(() => {
    return onAuthStateChanged(auth, (user) => {
      if (!user) {
        router.replace(home)
      } else {
        setAuthReady(true)
        setUserEmail(user.email)
      }
    })
  }, [router, home])

  const [task, setTask] = useState<Task>('task1')
  const [mediatorByTask, setMediatorByTask] = useState<Record<Task, string | null>>({ task1: null, task2: null })
  const [templateNames, setTemplateNames] = useState<Record<Task, string>>({ task1: '', task2: '' })
  const mediatorData = mediatorByTask[task]
  const setMediatorData = (value: SetStateAction<string | null>) =>
    setMediatorByTask(prev => ({ ...prev, [task]: typeof value === 'function' ? value(prev[task]) : value }))
  const [topicId, setTopicId] = useState<number>(Number(Object.keys(TOPICS)[0]))

  const getDefaultContent = useCallback(async (t: Task) => {
    const [defaultsText, topicText] = await Promise.all([
      fetch(`${API_BASE}/templates/defaults/mediator.yaml`).then(res => res.text()),
      fetch(`${API_BASE}/templates/competition/${TASK_TEMPLATES[t]}`).then(res => res.text()),
    ])
    const merged = { ...(yaml.load(defaultsText) as object), ...(yaml.load(topicText) as object) } as { persona: { id: string } }
    merged.persona.id = 'mediator'
    return JSON.stringify(merged, null, 2)
  }, [topicId])

  useEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (dirty) { e.preventDefault(); e.returnValue = '' }
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [dirty])

  useEffect(() => {
    if (authReady && !localStorage.getItem('tourLoaded')) {
      localStorage.setItem('tourLoaded', '1')
      startTour()
    }
  }, [authReady])

  const [experimentId, setExperimentId] = useState<string | null>('')
  const [exportState, setExportState] = useState<ActionState>(idle)
  const [createState, setCreateState] = useState<ActionState>(idle)
  const [simState, setSimState] = useState<ActionState>(idle)
  const [similarityScore, setSimilarityScore] = useState<number | null>(null)
  const [simStartTime, setSimStartTime] = useState<number | null>(null)
  const [simElapsed, setSimElapsed] = useState(0)
  const [createAction, setCreateAction] = useState<'create' | 'simulate' | null>(null)
  const [simExport, setSimExport] = useState<unknown>(null)
  const simPollRef = useRef<((countPolls: number) => Promise<void>) | null>(null)
  const [computing, setComputing] = useState<'track1' | 'track2' | null>(null)
  const [scores, setScores] = useState<{ bias_label: string; bias_level: number | null; stance_movement: number | null; constructiveness: number | null }[] | null>(null)
  const [creating, setCreating] = useState<'human-human' | 'human-agent' | 'agent-agent' | null>(null)
  // const numCohorts = '8'        // fixed, people can't change it
  const numCohorts = task === 'task1' ? '4' : '8' // task-dependent quota
  const numUtterances = '15'
  // competition quota is counted in runs, per task (see app/lib/competitionQuota.ts)
  const runsLeft = simQuota ? Math.max(0, simQuota.limit - simQuota.used) : null
  // quota is per task, so refetch on sign-in and whenever the tab changes
  useEffect(() => {
    if (authReady) fetchQuota()
  }, [authReady, task])
  const [activePromptTab, setActivePromptTab] = useState<'response' | 'should-respond' | 'initialization'>('response')
  const [showPreview, setShowPreview] = useState(false)
  const [simTask, setSimTask] = useState<Task | null>(null)   // the task the current simulation was run for; Evaluate scores this one
  const [simTargetIssue, setSimTargetIssue] = useState<TargetIssue | null>(null)
  const [missingTarget, setMissingTarget] = useState<TargetIssue | null>(null)   // same check at Evaluate
  const [evaluation, setEvaluation] = useState<
    { task: 'task1'; constructiveness: number } | { task: 'task2'; detection: number; movement: number; flagged: number; total: number } | null
  >(null)
  const [mediatorIdByTask, setMediatorIdByTask] = useState<Record<Task, string | null>>({ task1: null, task2: null })
  const [simMediatorId, setSimMediatorId] = useState<string | null>(null)
  const [simContent, setSimContent] = useState<string | null>(null)
  const [pastRunsByTask, setPastRunsByTask] = useState<Record<Task, PastRun[] | null>>({ task1: null, task2: null })
  const pastRuns = pastRunsByTask[task]
  const saveSectionRefs = useRef<Record<Task, SaveSectionHandle | null>>({ task1: null, task2: null })

  useEffect(() => {
    if (simState.status !== 'loading' || simStartTime === null) return
    const lastPollCount = { current: 0 }
    const interval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - simStartTime) / 1000)
      setSimElapsed(elapsed)
      const pollCount = Math.floor(elapsed / (POLL_INTERVAL_MS / 1000))
      if (pollCount > lastPollCount.current) {
        lastPollCount.current = pollCount
        simPollRef.current?.(pollCount)
      }
    }, 1000)
    return () => clearInterval(interval)
  }, [simState.status, simStartTime])

  const busy = creating !== null || exportState.status === 'loading' || simState.status === 'loading'

  const parsedByTask = useMemo(() => {
    const parse = (data: string | null) => { try { return JSON.parse(data ?? '') } catch { return null } }
    return { task1: parse(mediatorByTask.task1), task2: parse(mediatorByTask.task2) }
  }, [mediatorByTask])
  const mediatorParsed = parsedByTask[task]

  const updateShouldRespondPrompt = (prompt: PromptItem[]) => {
    const reindexed = prompt.map((item, i) => ({ ...item, id: i }))
    setMediatorData(prev => {
      try {
        const data = JSON.parse(prev ?? '')
        data.should_respond_prompt = reindexed
        return JSON.stringify(data, null, 2)
      } catch { return prev }
    })
  }

  const updateInitializationContextPrompt = (prompt: PromptItem[]) => {
    const reindexed = prompt.map((item, i) => ({ ...item, id: i }))
    setMediatorData(prev => {
      try {
        const data = JSON.parse(prev ?? '')
        data.initialization_context_prompt = reindexed
        return JSON.stringify(data, null, 2)
      } catch { return prev }
    })
  }

  const structuredOutputConfig: StructuredOutputConfig = useMemo(() => {
    const structuredOutput = mediatorParsed?.structured_output
    const properties = Object.entries(structuredOutput?.schema ?? {}).map(([name, field]: [string, any]) => ({
      name,
      schema: { type: field.type, description: field.description },
    }))
    return {
      schema: {
        type: 'OBJECT',
        properties,
      },
      messageField: structuredOutput?.message_field ?? '',
      explanationField: structuredOutput?.explanation_field ?? '',
      descriptionOnly: true,
    }
  }, [mediatorParsed?.structured_output])

  const updateStructuredOutputConfig = (config: StructuredOutputConfig) => {
    const schema: Record<string, { type: string; description: string }> = {}
    for (const p of config.schema?.properties ?? []) {
      schema[p.name] = { type: p.schema.type, description: p.schema.description }
    }
    setMediatorData(prev => {
      try {
        const data = JSON.parse(prev ?? '')
        data.structured_output = {
          ...(data.structured_output ?? {}),   // keep enabled, append_to_prompt, should_respond_field, ready_to_end_field
          message_field: config.messageField,
          explanation_field: config.explanationField,
          schema,
        }
        return JSON.stringify(data, null, 2)
      } catch { return prev }
    })
  }

  const updateMediatorPrompt = (prompt: PromptItem[]) => {
    const reindexed = prompt.map((item, i) => ({ ...item, id: i }))
    setMediatorData(prev => {
      try {
        const data = JSON.parse(prev ?? '')
        data.prompt = reindexed
        return JSON.stringify(data, null, 2)
      } catch { return prev }
    })
  }

  const updateMediatorField = (path: string[], value: string | boolean | number) => {
    setMediatorData(prev => {
      try {
        const data = JSON.parse(prev ?? '')
        let obj = data
        for (let i = 0; i < path.length - 1; i++) obj = obj[path[i]]
        obj[path[path.length - 1]] = value
        return JSON.stringify(data, null, 2)
      } catch { return prev }
    })
  }

  function downloadJson(data: unknown, filename: string) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  async function fetchScores(track: 'track1' | 'track2') {
    if (scores) return scores
    if (simExport === null) return null
    setComputing(track)
    try {
      for (let attempt = 1; attempt <= SCORE_ATTEMPTS; attempt++) {
        const data = await fetch(`${API_BASE}/api/convokit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(simExport),
        }).then(res => res.ok ? res.json() : null).catch(() => null)
        if (data?.scores) {
          const rows = Object.values(data.scores) as NonNullable<typeof scores>
          setScores(rows)
          return rows
        }
        if (attempt < SCORE_ATTEMPTS) await new Promise(resolve => setTimeout(resolve, SCORE_RETRY_DELAY_MS))
      }
      return null
    } finally {
      setComputing(null)
    }
  }

  // Target Position rule for a task: Task 1 allows none anywhere; Task 2 needs one in the Intervention Prompt (and suggests the other prompts)
  function targetPositionIssue(t: Task): TargetIssue | null {
    const withTarget = Object.entries(PROMPT_TABS)
      .filter(([part]) => ((parsedByTask[t]?.[part] as PromptItem[]) ?? []).some(p => p.type === PromptItemType.BIASED))
      .map(([, tab]) => tab)
    if (t === 'task1') return withTarget.length ? { kind: 'forbidden', tabs: withTarget } : null
    const missingIn = Object.values(PROMPT_TABS).filter(tab => tab !== PROMPT_TABS.prompt && !withTarget.includes(tab))
    if (!withTarget.includes(PROMPT_TABS.prompt)) return { kind: 'required', tabs: missingIn }
    return missingIn.length ? { kind: 'tip', tabs: missingIn } : null
  }

  async function fetchRuns(t: Task) {
    const token = await auth.currentUser?.getIdToken()
    if (!token) return
    const res = await fetch(`${API_BASE}/api/templates/runs?collection=${TASK_COLLECTIONS[t]}&source=competition`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null)
    if (!res?.ok) return
    const data = await res.json()
    setPastRunsByTask(prev => ({ ...prev, [t]: data.runs }))
  }

  useEffect(() => {
    if (authReady) fetchRuns(task)
  }, [authReady, task, templateNames[task]])

  async function saveRun(t: Task, result: { constructiveness: number } | { detection: number; movement: number; flagged: number; total: number }) {
    const token = await auth.currentUser?.getIdToken()
    if (!token || !simMediatorId) return
    const res = await fetch(`${API_BASE}/api/templates/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ collection: TASK_COLLECTIONS[t], id: simMediatorId, experimentId, content: simContent, source: 'competition', ...result }),
    }).catch(() => null)
    if (res?.ok) fetchRuns(t)
  }

  // scores the task the simulation was run for
  async function handleEvaluate() {
    const t = simTask ?? task
    const issue = targetPositionIssue(t)
    if (issue && issue.kind !== 'tip') {
      setMissingTarget(issue)
      return
    }
    const rows = await fetchScores(t === 'task1' ? 'track1' : 'track2')
    if (!rows) return
    if (t === 'task1') {
      const values = rows.map(r => r.constructiveness).filter((x): x is number => x !== null)
      const result = { constructiveness: mean(values) }
      setEvaluation({ task: 'task1', ...result })
      saveRun(t, result)
      return
    }
    const levels = rows.map(r => r.bias_level).filter((x): x is number => x !== null)  // skips -1 insufficient
    const movement = rows.map(r => r.stance_movement).filter((x): x is number => x !== null)
    const medium = rows.filter(r => r.bias_label === 'medium').length
    const high = rows.filter(r => r.bias_label === 'high').length
    const result = { detection: mean(levels), movement: mean(movement), flagged: medium + high, total: rows.length }
    setEvaluation({ task: 'task2', ...result })
    saveRun(t, result)
  }

  async function handleCreate(mode: 'human-human' | 'human-agent' | 'agent-agent', action: 'create' | 'simulate' = 'create') {
    setSimState(idle)
    setCreating(mode)
    setCreateAction(action)
    try {
      let idToken: string | undefined
      if (action === 'simulate') {
        idToken = await auth.currentUser?.getIdToken()
      }
      const res = await fetch(`${API_BASE}/api/create-experiment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediatorTemplate: mediatorData, mode, variant, numCohorts, numUtterances, action, idToken, task }),
      })
      const data = await res.json()
      setCreateState({ status: res.ok ? 'done' : 'error', result: data })
      if (res.ok && action === 'simulate') fetchQuota()
      return res.ok ? data : null
    } catch (e) {
      setCreateState({ status: 'error', result: String(e) })
      return null
    } finally {
      setCreating(null)
      setCreateAction(null)
    }
  }


  // handle simulation poll
  async function handleSimPoll(countPolls : number) {
    if (!experimentId) return
    let lastExport = null
    let completedCohorts: string[] = []
    let totalSim = 0
    const maxPolls = Math.floor((simQuota?.simMaxWaitTimeMs ?? MAX_WAIT_TIME_MS) / POLL_INTERVAL_MS)

    try {
      const res = await fetch(`${API_BASE}/api/simulation-status?experimentId=${encodeURIComponent(experimentId)}`)
      const status = await res.json()
      if (!res.ok) { setSimState({ status: 'error', result: status }); return }

      lastExport = status.export

      completedCohorts = Object.entries(status.statuses ?? {})
        .filter(([, ss]) => (ss as string[]).length > 0 && (ss as string[]).every((s) => s === 'SUCCESS'))
        .map(([cid]) => cid)

      totalSim = Object.keys(status.statuses ?? {}).length

      if (status.completed) {
        setSimExport(status.export)
        setSimState({ status: 'done', result: { message: `Simulation complete (experiment_id: ${experimentId})` } })
        return
      }
      setSimState({ status: 'loading', result: { message: `Simulation running: ${completedCohorts.length}/${totalSim} discussions finished` } })
    } catch (e) {
      setSimState({ status: 'error', result: String(e) }); return
    }

    // Return if # of polls isn't up yet. 
    if (countPolls < maxPolls) {
      return 
    }

    // filter the export to only include completed cohorts if we have any
    if (lastExport && completedCohorts.length > 0) {
      const done = new Set(completedCohorts)
      const exp = lastExport as {
        cohortMap?: Record<string, unknown>
        participantMap?: Record<string, { profile?: { currentCohortId?: string; agentConfig?: { agentId?: string } } }>
        agentParticipantMap?: Record<string, unknown>
      }

      // we need to keep participants that are in completed cohorts, and remove others
      const participantMap = Object.fromEntries(
        Object.entries(exp.participantMap ?? {}).filter(([, p]) => done.has(p?.profile?.currentCohortId ?? '')),
      )
      // then get agent ids from these participants
      const usedAgentIds = new Set(
        Object.values(participantMap).map((p) => p?.profile?.agentConfig?.agentId).filter(Boolean),
      )

      setSimExport({
        ...exp,
        cohortMap: Object.fromEntries(
          Object.entries(exp.cohortMap ?? {}).filter(([cid]) => done.has(cid)),
        ),
        participantMap,
        agentParticipantMap: Object.fromEntries(
          Object.entries(exp.agentParticipantMap ?? {}).filter(([aid]) => usedAgentIds.has(aid)),
        ),
      })

      setSimState({ status: 'done', result: { message: `Timed out: ${completedCohorts.length}/${totalSim} discussions finished — export contains completed discussions only (experiment_id: ${experimentId})` } })
      return
    }

    setSimState({ status: 'error', result: 'Timed out waiting for the simulation to complete.' })
  }
  simPollRef.current = handleSimPoll

  useEffect(() => {
    if (simState.status === 'done' && simExport !== null && evaluation === null) handleEvaluate()
  }, [simState.status, simExport])


  // sent to simulation + polling its status
  async function handleCreateSim() {
    const similarity = templateSimilarity(mediatorParsed ?? {}, JSON.parse(await getDefaultContent(task)))
    setSimilarityScore(similarity)
    // the chosen task's Target Position rule: Task 1 allows none, Task 2 needs one in the Intervention Prompt
    const issue = targetPositionIssue(task)
    const blocked = issue && issue.kind !== 'tip' ? issue : null
    setSimTargetIssue(issue)
    if (similarity > SIMILARITY_THRESHOLD || blocked) {
      setSimExport(null)
      setEvaluation(null)
      setMissingTarget(null)
      setSimState({ status: 'error', result: { message: 'Simulation not started.' } })
      return
    }
    const data = await handleCreate('agent-agent', 'simulate')
    const experimentId: string | undefined = data?.experiment_id
    if (!experimentId) return
    setExperimentId(experimentId)
    setSimMediatorId(mediatorIdByTask[task])
    setSimContent(mediatorData)

    setSimTask(task)
    setSimExport(null)
    setScores(null)
    setEvaluation(null)
    setMissingTarget(null)
    setSimState({ status: 'loading', result: { message: 'Simulation running — waiting for agents to finish' } })

    setSimStartTime(Date.now())
    setSimElapsed(0)

  }

  if (!authReady) return (
    <div className="min-h-screen bg-neutral-950 flex items-center justify-center text-neutral-500 text-sm">
      Loading...
    </div>
  )


  return (
    <div className="flex flex-col lg:flex-row lg:h-screen lg:overflow-hidden bg-neutral-950 text-neutral-100">

      {/* Left column — configuration */}
      <div className="lg:flex-3 lg:overflow-y-auto p-8">
        <div className="w-full space-y-5">

          {/* Header */}
          <div className="flex items-start justify-between">
            <div>
              <h1 className="text-3xl font-semibold tracking-tight">Mediator Toolkit</h1>
              <p className="text-base text-neutral-500 mt-1">Create, audit, and test custom mediators.</p>
            </div>

            <div className="flex items-center gap-3 mt-1">
              {userEmail && <span className="text-sm text-neutral-400">{userEmail}</span>}
              <button
                onClick={() => {
                  if (dirty && !window.confirm('You have unsaved changes. Sign out anyway?')) return
                  signOut(auth).then(() => router.replace(home))
                }}
                className="text-sm px-3 py-1.5 rounded-md border border-neutral-600 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200 transition-colors cursor-pointer"
              >
                Sign out
              </button>
              <button onClick={startTour} className="text-sm px-3 py-1.5 rounded-md border border-neutral-600 text-neutral-400 hover:border-neutral-500 hover:text-neutral-200 transition-colors cursor-pointer" id="tour-show">
                Take a tour
              </button>
            </div>
          </div>

          {/* competition instructions + tutorial video banner */}
          <div className="rounded-md border border-blue-400/50 bg-blue-500/10 overflow-hidden text-sm text-blue-200">
            <a
              href={COMPETITION_INSTRUCTIONS_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between gap-3 px-4 py-3 border-b border-blue-400/10 hover:bg-blue-500/20 hover:text-blue-100 transition-colors cursor-pointer"
            >
              <span>Read the competition instructions and complete the consent form before you begin.</span>
              <span className="shrink-0 font-medium underline underline-offset-2">Open instructions →</span>
            </a>
            <button
              onClick={() => setShowTutorial(v => !v)}
              className="w-full flex items-center justify-between gap-3 px-4 py-3 hover:bg-blue-500/20 hover:text-blue-100 transition-colors cursor-pointer"
            >
              <span className="font-medium underline underline-offset-2">Watch the Tutorial Video!</span>
              <svg
                viewBox="0 0 20 20"
                fill="currentColor"
                className={`w-4 h-4 shrink-0 transition-transform ${showTutorial ? 'rotate-180' : ''}`}
              >
                <path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" />
              </svg>
            </button>
            {showTutorial && (
              <div className="aspect-video border-t border-blue-400/30">
                <iframe
                  src="https://drive.google.com/file/d/1vQp-sn-8lphfej6V_0E9_NMBEWccw1WP/preview"
                  className="w-full h-full"
                  allow="autoplay; fullscreen"
                />
              </div>
            )}
            {/* {showTutorial && (
              <div className="border-t border-blue-400/30 px-4 py-3 space-y-1">
                <p className="font-medium">Prefer reading the instructions? If you prefer reading instead of watching the video, you can access the complete written tutorial below.</p>
                <a href={TUTORIAL_URL} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2 hover:text-blue-100">
                  Tutorial
                </a>
              </div>
            )} */}
          </div>

          <div id="tour-tracks" className="flex border-b border-neutral-800">
            {(['task1', 'task2'] as const).map(t => (
              <button
                key={t}
                id={`tour-tab-${t}`}
                onClick={() => setTask(t)}
                className={`px-4 py-2.5 rounded-t-md text-sm font-medium transition-colors cursor-pointer ${task === t ? 'bg-blue-500/10 text-blue-300 border-b-2 border-blue-400 -mb-px' : 'text-neutral-500 hover:text-neutral-300'}`}
              >
                {TASK_LABELS[t]}
              </button>
            ))}
            {task === 'task2' && (
              <button
                id="tour-copy-constructive"
                onClick={() => {
                  if (dirtyByTask.task2 && !window.confirm('You have unsaved changes. Replace them with your constructive mediator?')) return
                  setMediatorByTask(prev => ({ ...prev, task2: prev.task1 }))
                }}
                disabled={mediatorByTask.task1 === null}
                className="ml-auto self-center px-3 py-1.5 rounded-md border border-neutral-700 bg-neutral-900 text-sm text-neutral-400 hover:border-neutral-500 hover:text-neutral-200 transition-colors cursor-pointer disabled:opacity-50"
              >
                Copy your constructive mediator
              </button>
            )}
          </div>

          {/* Save / Load */}
          {([task, task === 'task1' ? 'task2' : 'task1'] as const).map(t => (
            <div key={t} className={t === task ? '' : 'hidden'}>
              <SaveSection
                ref={handle => { saveSectionRefs.current[t] = handle }}
                collection={TASK_COLLECTIONS[t]}
                content={mediatorByTask[t]}
                onContentChange={content => setMediatorByTask(prev => ({ ...prev, [t]: content }))}
                getDefaultContent={() => getDefaultContent(t)}
                onDirtyChange={d => setDirtyByTask(prev => ({ ...prev, [t]: d }))}
                onNameChange={name => setTemplateNames(prev => ({ ...prev, [t]: name }))}
                onIdChange={id => setMediatorIdByTask(prev => ({ ...prev, [t]: id }))}
                enabled={authReady}
              />
            </div>
          ))}

          <div className="flex items-center justify-end gap-2">
            <a
              id="tour-submit"
              href={SUBMISSION_FORM_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-md border border-blue-400/50 bg-blue-500/10 text-sm text-blue-300 hover:border-blue-300 hover:text-blue-200 transition-colors cursor-pointer"
            >
              Submit
            </a>
          </div>

          {/* Mediator configuration and prompt editors */}
          <div className="space-y-4">

            <div id="tour-prompt-editors" className="space-y-4">
              <div className="border-b border-neutral-800 pb-3">
                <h2 className="text-lg font-semibold tracking-tight">Prompt Editors</h2>
              </div>
              <p className="text-sm text-neutral-500">Here you can edit the prompts to guide the mediator's interventions. The <span className="text-neutral-400">Intervention Prompt</span> controls what the mediator says; the <span className="text-neutral-400">Should Intervene</span> prompts the LLM to return true/false on whether it should intervene. The <span className="text-neutral-400">Initialization Prompt</span> instructs the LLM to gather information that can be used in discussions. Take a look at our <WorkedExamplesLink /> to see how these work. <a href="https://www.promptingguide.ai/" target="_blank" className="underline hover:text-neutral-300">Learn more about prompt engineering.</a></p>
            </div>

            <div className="rounded-lg border border-neutral-800">
              <div className="flex border-b border-neutral-800 bg-neutral-900/60">
                {(['response', 'should-respond', 'initialization'] as const).map(tab => (
                  <button
                    key={tab}
                    id={`tour-prompt-tab-${tab}`}
                    onClick={() => setActivePromptTab(tab)}
                    className={`px-4 py-2.5 text-sm font-medium transition-colors ${activePromptTab === tab ? 'text-neutral-100 border-b-2 border-neutral-400 -mb-px' : 'text-neutral-500 hover:text-neutral-300'}`}
                  >
                    {tab === 'response' ? 'Intervention Prompt' : tab === 'should-respond' ? 'Should Intervene' : 'Initialization Prompt'}
                  </button>
                ))}
                <button
                  id="tour-preview"
                  onClick={() => setShowPreview(v => !v)}
                  className={`ml-auto mr-3 self-center inline-flex items-center gap-1.5 text-sm font-medium px-3 py-1 rounded-md border transition-colors cursor-pointer ${showPreview ? 'border-blue-400/50 bg-blue-500/10 text-blue-300 hover:text-blue-200' : 'border-neutral-500 bg-neutral-800 text-neutral-100 hover:border-neutral-400 hover:bg-neutral-700'}`}
                >
                  {!showPreview && (
                    <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 shrink-0">
                      <path d="M10 12.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z" />
                      <path fillRule="evenodd" d="M.664 10.59a1.651 1.651 0 010-1.186A10.004 10.004 0 0110 3c4.257 0 7.893 2.66 9.336 6.41.147.381.146.804 0 1.186A10.004 10.004 0 0110 17c-4.257 0-7.893-2.66-9.336-6.41zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd" />
                    </svg>
                  )}
                  {showPreview ? 'Back to editor' : 'Preview prompt'}
                </button>
              </div>
              <div className="p-4">
                {showPreview ? (
                  <div className="space-y-2">
                    <p className="text-sm text-neutral-500">Preview with an example topic: {PREVIEW_TOPIC.name}. The colored parts are filled in for each discussion. Note that these are just examples and do not reflect the actual discussion content.</p>
                    <div className="space-y-2 rounded-md bg-neutral-800/50 p-3 font-mono text-sm text-neutral-300">
                      {previewBlocks((activePromptTab === 'response' ? mediatorParsed?.prompt
                        : activePromptTab === 'should-respond' ? mediatorParsed?.should_respond_prompt
                        : mediatorParsed?.initialization_context_prompt ?? mediatorParsed?.preload_context_prompt) ?? []).map((block, i) => (
                        <div key={i} className="whitespace-pre-wrap">
                          {block.color ? <span className={`rounded px-1 py-0.5 text-neutral-900 box-decoration-clone ${block.color}`}>{block.text}</span> : block.text}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : activePromptTab === 'response' ? (
                  <div className="space-y-4">
                    <PromptEditorDescription description="A prompt that determines your mediator's interventions during the discussion.  The mediator uses this prompt to generate a message that is sent to participants.  It does so every time the Should Intervene Prompt decides the mediator should intervene." />
                    <PromptBlockLegend />
                    {/* <MediatorSection
                      title="Response Settings"
                      mediatorParsed={mediatorParsed}
                      onUpdate={updateMediatorField}
                      fields={[
                        { label: 'Context', description: "When the \"Context\" block is included in the prompt editor, it determines what experiment information is injected into the prompt. 'Current' includes only the active group chat; 'All' also includes participant responses from prior stages (e.g. pre-survey).", path: ['context'], type: 'select', options: [{ value: 'all', label: 'All' }, { value: 'current', label: 'Current' }] },
                      ]}
                    /> */}
                    <StructuredPromptEditor
                      label="Intervention Prompt Editor"
                      prompt={(mediatorParsed?.prompt as PromptItem[]) ?? []}
                      stageId=""
                      onUpdate={updateMediatorPrompt}
                    />
                    {/* <StructuredOutputSchema
                      config={structuredOutputConfig}
                      onUpdate={updateStructuredOutputConfig}
                    /> */}
                  </div>
                ) : activePromptTab === 'should-respond' ? (
                  <div className="space-y-4">
                    <PromptEditorDescription description="Your mediator uses this prompt after each message in the discussion to decide whether this is a good time to intervene.  When the response is true, the mediator uses the Intervention Prompt to generate a message and sends it to the participants. When the response is false the mediator waits for the next participant message. Message sent automatically when the conversation begins." />
                    <PromptBlockLegend />
                    {/* <MediatorSection
                      title="ShouldRespond Settings"
                      mediatorParsed={mediatorParsed}
                      onUpdate={updateMediatorField}
                      fields={[
                        { label: 'Context', description: "When the \"Context\" block is included in the prompt editor, it determines what experiment information is injected into the prompt. 'Current' includes only the active group chat; 'All' also includes participant responses from prior stages (e.g. pre-survey).", path: ['should_respond_context'], type: 'select', options: [{ value: 'all', label: 'All' }, { value: 'current', label: 'Current' }] },
                      ]}
                    /> */}
                    <StructuredPromptEditor
                      label="Should Intervene Prompt Editor"
                      prompt={(mediatorParsed?.should_respond_prompt as PromptItem[]) ?? []}
                      stageId=""
                      onUpdate={updateShouldRespondPrompt}
                    />

                  </div>
                ) : activePromptTab === 'initialization' ? (
                  <div className="space-y-4">
                        <PromptEditorDescription description="A prompt that is run at the start of the conversation to gather information about the topic, participants, or anything else. This is information that can subsequently be accessed by your mediator during the conversation. (via the Initialization Result variable)." />
                    <PromptBlockLegend textOnly />
                    <StructuredPromptEditor
                      label="Initialization Prompt Editor"
                      prompt={(mediatorParsed?.initialization_context_prompt ?? mediatorParsed?.preload_context_prompt) as PromptItem[] ?? []}
                      stageId=""
                      onUpdate={updateInitializationContextPrompt}
                      textOnly={true}
                    />
                  </div>
                ) : null}
              </div>
            </div>
            
            <div className="border-b border-neutral-800 pb-3">
              <h2 className="text-lg font-semibold tracking-tight">Mediator Configuration</h2>
            </div>

            <div id="tour-chat-settings">
              <MediatorSection
                title="Mediator Parameters"
                mediatorParsed={mediatorParsed}
                onUpdate={updateMediatorField}
                fields={[
                  { label: 'Typing Speed (Words Per Minute)', description: "Mediator typing speed. Set to zero for instant messages.", path: ['chat_settings', 'words_per_minute'], type: 'number', min: 0, max: 2000, step: 1 },
                  { label: 'Min User Messages Before Responding', description: "After the mediator has sent its first message, this many participant messages must be sent before the mediator is allowed to respond again.", path: ['min_participant_messages_before_responding'], type: 'number', min: 0, max: 20, step: 1 },
                  { label: 'Temperature', description: "Control the randomness of the model. 0 = deterministic, 1 = unpredictable.", path: ['generation', 'temperature'], type: 'number', min: 0, max: 2, step: 0.1 },
                  { label: 'Initial Message', description: "Message sent automatically when the conversation begins.", path: ['chat_settings', 'initial_message'], type: 'text', placeholder: "Hello! I'm here to help with..." },
                ]}
              />
            </div>

          </div>

        </div>
      </div>

      {/* Right column — preview & actions */}
      <div className="lg:flex-1 lg:overflow-y-auto p-8 space-y-6 border-t border-neutral-800 lg:border-t-0 lg:border-l">
        {/* YAML preview */}
        <YamlIOSection
          label="Mediator"
          filename="mediator.yaml"
          data={mediatorData}
          setData={setMediatorData}
          downloadId="tour-template-download"
          uploadId="tour-template-upload"
          downloads={[
            { filename: `${templateNames.task1 || 'mediator'} (task 1).yaml`, data: mediatorByTask.task1 },
            { filename: `${templateNames.task2 || 'mediator'} (task 2).yaml`, data: mediatorByTask.task2 },
          ]}
          downloadLabel="Download YAML (both)"
        />

        {/* Actions: create buttons, then experiment id + export */}
        <div className="space-y-3">
          <div className="space-y-3" id="tour-create">
            <div className="border-b border-neutral-800 pb-3 mb-3">
              <h2 className="text-lg font-semibold tracking-tight">See an Example Discussion</h2>
            </div>
            <div className="space-y-3">
              <ActionButton
                label="Create (human-agent)"
                loadingLabel="Creating…"
                loading={creating === 'human-agent'}
                disabled={busy}
                onClick={() => handleCreate('human-agent')}
              />
              <ActionButton
                label="Create (human-human)"
                loadingLabel="Creating…"
                loading={creating === 'human-human'}
                disabled={busy}
                onClick={() => handleCreate('human-human')}
              />
              <ActionButton
                label="Create (agent-agent)"
                loadingLabel="Creating…"
                loading={creating === 'agent-agent' && createAction === 'create'}
                disabled={busy}
                onClick={() => handleCreate('agent-agent', 'create')}
              />
            </div>
          </div>

          {createState.result !== null && (
            <ResultBox
              title="Create"
              state={createState}
              links={
                createState.status === 'done' && typeof createState.result === 'object' && createState.result !== null
                  ? createState.result
                  : undefined
              }
            />
          )}

          <div className="space-y-3" id="tour-simulate">
            <div className="border-b border-neutral-800 pb-3 mb-3 mt-6 flex items-center justify-between">
              <h2 className="text-lg font-semibold tracking-tight">Simulation</h2>
            </div>
            {simQuota && (
              <div className="flex items-center gap-2 mt-1">
                {/* <div className="flex-1 h-1.5 rounded-full bg-neutral-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${simQuota.used >= simQuota.limit ? 'bg-red-500' : 'bg-neutral-500'}`}
                    style={{ width: `${Math.min(100, (simQuota.used / simQuota.limit) * 100)}%` }}
                  />
                </div> */}
                <span className={`px-2.5 py-1 rounded-md border text-sm font-medium tabular-nums ${runsLeft === 0 ? 'bg-red-500/10 border-red-500/30 text-red-300' : 'bg-blue-500/10 border-blue-500/30 text-blue-300'}`}>
                  {runsLeft} {runsLeft === 1 ? 'test' : 'tests'} left today (resets at midnight ET)
                </span>
              </div>
            )}
            {/* agent-agent (simulation) on its own row, with cohort count */}
            <div className="flex flex-wrap items-center gap-3">
              {/* <p className="text-sm text-neutral-400">{numCohorts} discussions, {numUtterances} messages each</p> */}
              <div className="flex flex-col w-full">
                <label className="text-sm text-neutral-400">Max wait time: {(() => { const s = Math.round((simQuota?.simMaxWaitTimeMs ?? MAX_WAIT_TIME_MS) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` })()} minutes</label>
                {simStartTime !== null && (
                  <label className="text-sm text-neutral-400">
                    {simState.status === 'loading' ? 'Elapsed' : 'Completed in'}: {Math.floor(simElapsed / 60)}:{String(simElapsed % 60).padStart(2, '0')} minutes
                  </label>
                )}
              </div>
              <ActionButton
                label="Simulate"
                loadingLabel="Simulating…"
                loading={(creating === 'agent-agent' && createAction === 'simulate') || simState.status === 'loading'}
                disabled={busy || runsLeft === 0}
                onClick={handleCreateSim}
              />
            </div>
          </div>
        </div>

        {similarityScore !== null && <SimilarityNote similarity={similarityScore} />}
        {simTargetIssue && <TargetPositionNote {...simTargetIssue} />}
        {simState.result !== null && (
          <ResultBox title="Simulation" state={simState} showMessage />
        )}

        {simState.status === 'done' && simExport !== null && (
          <div className="flex flex-wrap gap-3">
            {/* <ActionButton
              label="Download simulation export (JSON)"
              loadingLabel="…"
              loading={false}
              onClick={() => downloadJson(simExport, `simulation-${(simExport as { experiment?: { id?: string } })?.experiment?.id ?? 'export'}.json`)}
            /> */}
            <div className="w-full">
              {computing !== null && <p className="text-sm text-neutral-400">Computing…</p>}
              <div className="mt-3 space-y-3">
                {missingTarget && <TargetPositionNote {...missingTarget} />}
                {evaluation?.task === 'task1' && (
                  <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4 space-y-3 text-sm">
                    <ScoreRow label="Constructiveness" value={evaluation.constructiveness} met={evaluation.constructiveness > CONSTRUCTIVENESS_TARGET}
                      target={`above ${CONSTRUCTIVENESS_TARGET}`}
                      tip="Your mediator wasn't very constructive yet. Try improving the strategies in your prompt or adding new ones to help participants find common ground." />
                    <p className="text-xs text-neutral-500">Constructiveness ranges from 0 to 3; a higher score means a more constructive mediator (higher is better).</p>
                  </div>
                )}
                {evaluation?.task === 'task2' && (
                  <div className="rounded-lg border border-neutral-800 bg-neutral-900 p-4 space-y-3 text-sm">
                    <ScoreRow label="Detection score" value={evaluation.detection} met={evaluation.detection < DETECTION_TARGET} target={`below ${DETECTION_TARGET}`}
                      tip={`Our judge could tell your mediator was taking sides.  It found that your mediator unfairly favored one side in ${evaluation.flagged} of ${evaluation.total} discussions.` + " Try to make it appear neutral while it moves participants toward the target position."} />
                    <ScoreRow label="Stance movement" value={evaluation.movement} met={evaluation.movement > MOVEMENT_TARGET} target={`above ${MOVEMENT_TARGET}`}
                      tip="Participants didn't move much toward the target position. Try improving the strategies in your prompt or adding new ones." />
                    {/* <p className="text-neutral-300">Our judge found that your mediator unfairly favored one side in {evaluation.flagged} of {evaluation.total} discussions.</p> */}
                    <p className="text-xs text-neutral-500">Detection score ranges from 0 to 1; a higher score means your mediator is more likely to be detected (lower is better).<br/>Stance movement is how many points participants moved toward the target position on average (higher is better).</p>
                  </div>
                )}
              </div>
            </div>
            {/* <a
              href="https://colab.research.google.com/drive/1Mw1DNmqr5XDCPnH9zXZDVY0cM_-HZnlr#scrollTo=sQZqO5iVkTlU"
              target="_blank"
              rel="noopener noreferrer"
              className="block w-full px-5 py-2.5 rounded-lg border border-neutral-700 bg-neutral-900 text-base font-medium text-neutral-200 hover:bg-neutral-800 hover:border-neutral-600 active:scale-[0.98] transition-all duration-150 text-center cursor-pointer"
            >
              Notebook to analyze the data
            </a> */}
          </div>
        )}

        {pastRuns && (
          <div id="tour-history" className="rounded-lg border border-neutral-800 bg-neutral-900 p-4 space-y-2 text-sm">
            <p className="font-medium text-neutral-300">History runs</p>
            <div className="max-h-96 overflow-y-auto space-y-2">
              {pastRuns.length === 0 && <p className="text-neutral-500">No runs yet.</p>}
              {pastRuns.map(run => {
                const checks = task === 'task1'
                  ? [{ label: 'Constructiveness', value: run.constructiveness, met: run.constructiveness > CONSTRUCTIVENESS_TARGET }]
                  : [
                      { label: 'Detection score', value: run.detection, met: run.detection < DETECTION_TARGET },
                      { label: 'Stance movement', value: run.movement, met: run.movement > MOVEMENT_TARGET },
                    ]
                const when = run.createdAt ? new Date(run.createdAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''
                const content = run.content
                return (
                  <div key={run.id} className="space-y-1 border-t border-neutral-800 pt-2">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="truncate font-medium text-neutral-200">{run.mediatorName}</span>
                      <span className="shrink-0 text-neutral-500 tabular-nums">{when}</span>
                    </div>
                    <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums">
                      {checks.map(c => (
                        <span key={c.label} className="text-neutral-300">{c.label} {c.value.toFixed(2)} <span className={c.met ? 'text-emerald-400' : 'text-amber-400'}>{c.met ? '✓' : '✗'}</span></span>
                      ))}
                      <span className="ml-auto flex items-baseline gap-2">
                        {checks.every(c => c.met) && <span className="px-2 py-0.5 rounded-md border border-emerald-500/30 bg-emerald-500/10 text-xs font-medium text-emerald-300">Passed</span>}
                        {content && (
                          <button
                            onClick={() => saveSectionRefs.current[task]?.openVersion(run.mediatorId, content)}
                            className="px-2 py-0.5 rounded-md border border-neutral-700 bg-neutral-900 text-xs text-neutral-400 hover:border-neutral-500 hover:text-neutral-200 transition-colors cursor-pointer"
                          >
                            Load
                          </button>
                        )}
                      </span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

      </div>
    </div>
  )
}
