<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import {
  Alert as AAlert,
  Badge as ABadge,
  Button as AButton,
  Card as ACard,
  Checkbox as ACheckbox,
  Collapse as ACollapse,
  CollapsePanel as ACollapsePanel,
  Divider as ADivider,
  Dropdown as ADropdown,
  Empty as AEmpty,
  Form as AForm,
  FormItem as AFormItem,
  FormItemRest as AFormItemRest,
  Input as AInput,
  InputNumber as AInputNumber,
  InputPassword as AInputPassword,
  InputSearch as AInputSearch,
  List as AList,
  ListItem as AListItem,
  Menu as AMenu,
  MenuItem as AMenuItem,
  Progress as AProgress,
  Segmented as ASegmented,
  Select as ASelect,
  Slider as ASlider,
  Space as ASpace,
  Switch as ASwitch,
  Tag as ATag,
  Textarea as ATextarea,
  Tooltip as ATooltip,
} from 'ant-design-vue';
import type { Core, NodeSingular } from 'cytoscape';
import type { TreeEntry } from '../../../shared/contracts';
import {
  graphEntityKinds,
  type GraphModelUpdate,
  type GraphEvidence,
} from '../../../shared/graph-semantic-contracts';
import GraphOverlay from './graph/GraphOverlay.vue';
import GraphInspectorContent from './graph/GraphInspector.vue';
import DirectoryTreeSelect from './DirectoryTreeSelect.vue';
import Icon from './Icon.vue';
import { graphLabels as labels, graphTaskErrorLabel } from './graph/labels';
import { centeredPan, graphCore, graphNeighbourhood, neighbourPosition } from './graph/GraphViewport';
import { graphApi } from '../graph-request';
import { createGraphWorkbench } from '../graph-workbench';
import { graphNavigation } from './graph/graph-navigation';
import { useWorkspaceMainMenu } from '../workspace-main-menu';
import '../graph.css';
const props = defineProps<{ tree: TreeEntry[]; noteId?:string; initialFocus?:string; initialPanel?:string }>();
const emit = defineEmits<{ back: []; relations: [id?:string]; ready: []; 'open-note': [id: string, line?: number]; 'menu-select': []; 'ask-assistant':[request:import('../../../shared/ai-contracts').AiLaunch] }>();
const model = createGraphWorkbench(graphApi),
  { state } = model;
const canvas = ref<HTMLElement>();
const view = ref<'graph' | 'list'>('graph');
const colorBy = ref<'type' | 'community'>('type');
const panel = ref('');
const mobile = ref(false);
const compactCanvas = ref(false);
type CanvasMode='auto'|'near'|'core'|'all';
const canvasMode = ref<CanvasMode>('auto');
const manualViewport = ref(false);
const centre = ref('');
const loadedNote=computed(()=>state.result?.nodes.find(n=>n.kind==='note' && n.id===props.noteId));
const core = computed(()=>state.result && graphCore(state.result));
const nearby = computed(() => {
  const result = state.result, query = state.resultQuery;
  if (!result || query?.target || query?.mode==='orphans' || (query?.focus && query.depth === 2))return;
  return graphNeighbourhood(result, query?.focus || centre.value || loadedNote.value?.id);
});
const displayMode=computed(()=>{
  const q=state.resultQuery;
  if(q?.target || q?.mode==='orphans'||(q?.focus&&q.depth===2))return 'all';
  if(canvasMode.value==='all')return 'all';
  if(nearby.value && (canvasMode.value==='near' ||
     (canvasMode.value==='auto' && (compactCanvas.value || q?.focus || loadedNote.value))))return 'near';
  return core.value?.nodes.length?'core':'all';
});
const localGraph = computed(() => displayMode.value==='near'?nearby.value:undefined);
const projection=computed(()=>localGraph.value||(displayMode.value==='core'?core.value:state.result));
const graphError = ref('');
const draft = ref<GraphModelUpdate>();
const overlayRef = ref<InstanceType<typeof GraphOverlay>>();
// Ant form slots can finish their closing render after the draft is cleared.
const modelDraft = computed<GraphModelUpdate>(
  () =>
    draft.value || {
      expectedVersion: 0,
      provider: 'none',
      baseUrl: '',
      model: '',
      automatic: true,
      remoteContentAllowed: false,
      timeoutMs: 60000,
      maxInputCharacters: 12000,
      outputFormat: 'schema',
    },
);
const baseline = ref('');
const secret = ref('');
const clearKey = ref(false);
const testMessage = ref('');
const question = ref('');
const viewName = ref('');
const reviewStatus = ref('suggested');
const reviewSearch = ref('');
const edits = ref<Record<string, string>>({});
const node = computed(() => state.result?.nodes.find((n) => n.id === state.selectedId));
const edge = computed(() => state.result?.edges.find((e) => e.id === state.selectedId));
const canvasHint=computed(()=> node.value || localGraph.value?.root);
const pinnedEvidence=computed(()=>node.value?.evidence[0] || edge.value?.evidence[0]);
const questionNotes=computed(()=>{
  const selected=node.value;
  if(selected?.kind==='note')return [selected.id];
  const evidence=selected?.evidence??edge.value?.evidence??[];
  return [...new Set(evidence.map(e=>e.noteId).filter((id):id is string=>!!id))].slice(0,8);
});
function continueInAssistant(){
  if(!question.value.trim())return;
  if(!questionNotes.value.length&&!confirm('当前没有可引用的图谱原文。要在知识助手中预览全库检索结果吗？'))return;
  emit('ask-assistant',{job:'ask',question:question.value.trim(),noteIds:questionNotes.value.slice()});
}

const expandedTools = ref(false);
const graphLocation = defineModel<import('../app-catalog').AppLocation>('graphLocation');
watch(() => graphLocation.value?.graphView, mode => {
  const next = mode === 'notes' ? 'notes' : 'knowledge';
  if (state.query.view !== next) {state.query.view=next;refresh();}
});
const anchorNote = computed(() => {
  if (node.value?.kind === 'note') return node.value.id;
  if (pinnedEvidence.value?.noteId) return pinnedEvidence.value.noteId;
  if (loadedNote.value) return loadedNote.value.id;
  if (canvasHint.value?.kind === 'note') return canvasHint.value.id;
  return undefined;
});
function openMap() {
  emit('relations', anchorNote.value);
}
const provenance = computed(() => {
  const labels = {reference:'引用', mentions:'概念', cooccurs:'概念共现', similarity:'相似度', semantic:'语义', manual:'手工'};
  const counts = new Map<string, number>();
  for (const edge of state.result?.edges || []) {
    const label = labels[edge.kind];
    counts.set(label, (counts.get(label) || 0) + 1);
  }
  return [...counts].map(([label,count]) => label + ' ' + count).join(' · ');
});
const similarityThreshold = computed({
  get: () => state.query.similarityThreshold ?? 0.65,
  set: (value: number) => {
    state.query.similarityThreshold = value;
  },
});
const similarityStatus = computed(() => state.result?.similarity || state.status?.similarity);
const similarityNotice = computed(() => {
  if (!state.query.includeSimilarity || !similarityStatus.value) return '';
  const s = similarityStatus.value;
  if (s.state === 'unconfigured')
    return '语义相似尚未启用：请在“设置 → 搜索与索引”准备向量模型并建立索引。';
  if (s.state === 'invalid' || s.invalidNotes > 0)
    return `向量索引已就绪 ${s.readyNotes} / ${s.totalNotes} 篇，部分索引无法使用，请在“设置 → 搜索与索引”检查或重建索引。`;
  if (s.truncated) return '当前比较了部分笔记，可选择起点进行局部探索。';
  if (s.state === 'pending' || s.state === 'partial')
    return `向量索引已就绪 ${s.readyNotes} / ${s.totalNotes} 篇；其余笔记完成索引后会自动参与比较。`;
  return '';
});
const dirty = computed(
  () =>
    panel.value === 'model' &&
    !!draft.value &&
    (!!secret.value || clearKey.value || JSON.stringify(draft.value) !== baseline.value),
);
function hasUnsavedChanges() {
  return state.busy || dirty.value;
}
async function requestLeave(): Promise<boolean> {
  if (state.busy) return false;
  if (!dirty.value) return true;
  return (await overlayRef.value?.requestClose()) ?? false;
}
async function selectHostedMenu(id: string) {
  if (id === 'relations') return openMap();
  if (id === 'discover') {
    graphLocation.value = { tool: 'discover', graphNote: anchorNote.value };
    return;
  }
  if (id === 'knowledge' || id === 'notes') {
    if (!await requestLeave() || disposed) return;
    panel.value = '';
    changeGraphView(id);
  } else if (!await openPanel(id)) return;
  emit('menu-select');
}
const hostedNavigation = useWorkspaceMainMenu(computed(() =>
  graphNavigation(panel.value || state.query.view || 'knowledge', selectHostedMenu, state.status, state.busy)
));
defineExpose({ hasUnsavedChanges, requestLeave });
const title = computed(
  () =>
    ({
      model: '模型设置',
      tasks: '后台分析',
      review: '关系审核',
      filters: '筛选与路径',
      views: '视图与导出',
      ask: '图谱问答',
    })[panel.value] || '详情',
);

const colors: Record<string, string> = {
  note: '#7188a5',
  concept: '#6b9c9a',
  person: '#a78bba',
  organization: '#b0996a',
  place: '#78a17c',
  event: '#b98780',
  technology: '#779fc0',
};
const statusText = computed(() =>
  state.status?.provider === 'none' &&
  state.status.state === 'waiting-model' &&
  state.status.pending === 0
    ? '基础分析就绪'
    : {
        idle: '已更新',
        running: '分析中',
        paused: '已暂停',
        'waiting-model': '等待模型',
        failed: '部分失败',
        queued: '等待分析',
      }[state.status?.state || 'idle'],
);
const folders = computed(() => {
  const result: string[] = [];
  function walk(entries: TreeEntry[]) {
    for (const item of entries)
      if (item.type === 'folder') {
        result.push(item.path);
        walk(item.children || []);
      }
  }
  walk(props.tree);
  return result;
});
const folderOptions = computed(() => folders.value.map((path) => ({ label: path, value: path })));
const nodeTypeOptions = ['note', ...graphEntityKinds].map((value) => ({
  value,
  label: labels[value],
}));
const relationTypeOptions = [
  'reference',
  'mentions',
  'cooccurs',
  'similarity',
  'semantic',
  'manual',
].map((value) => ({ value, label: labels[value] }));
const availableNodeOptions = computed(() =>
  (state.result?.nodes || []).map((item) => ({ value: item.id, label: item.title })),
);
const providerOptions = [
  { value: 'none', label: '基础本地分析' },
  { value: 'ollama', label: 'Ollama · 本地模型' },
  { value: 'openai-compatible', label: 'OpenAI 兼容 API' },
];
const progressPercent = computed(() =>
  Math.min(
    100,
    Math.round(((state.status?.completed || 0) / Math.max(1, state.status?.total || 0)) * 100),
  ),
);
const statusKind = computed<'default' | 'processing' | 'success' | 'error'>(() =>
  state.status?.state === 'failed'
    ? 'error'
    : state.status?.state === 'running' || state.status?.state === 'queued'
      ? 'processing'
      : state.status?.state === 'paused'
        ? 'default'
        : 'success',
);
const panelDescription = computed(
  () =>
    ({
      filters: '缩小范围，聚焦值得探索的联系。',
      tasks: '查看自动分析进度，管理待处理和失败的资料。',
      model: '选择基础分析，或连接已有的本地模型与模型 API。',
      review: '核对原文证据，再确认、修改或忽略模型建议。',
      views: '保存探索范围，或导出当前图谱。',
      ask: '根据原文证据提问，回答保留可追溯的来源。',
    })[panel.value],
);
function changeGraphView(value: string | number) {
  if (value === 'notes' || value === 'knowledge') {
    state.query.view = value;
    graphLocation.value = { graphView: value, graphNote: anchorNote.value };
    refresh();
  }
}
function changeDisplayView(value: string | number) {
  if (value === 'graph' && state.selectedId) centre.value = state.selectedId;
  view.value = value === 'list' ? 'list' : 'graph';
}
function nodeTitle(id: string) {
  return state.result?.nodes.find((item) => item.id === id)?.title || '笔记';
}
let cy: Core | undefined,
  disposed = false,
  renderGeneration = 0;
const positionCache = new Map<string, { x: number; y: number }>();
let hasLaidOut = false;
let localLayout = false, layoutKey = '', resultKey = '';
let previousSize = {width:0,height:0};
let frame = 0;
let landscapeLayout = false;
function layoutNeighbours(force = false) {
  const local = localGraph.value;
  const box = canvas.value;
  if (!local || !cy || !box?.clientWidth) return;
  const landscape = box.clientWidth >= 400 && box.clientWidth > box.clientHeight * 2;
  if (force || landscape !== landscapeLayout) {
    landscapeLayout = landscape;
    local.nodes.forEach((n, i) =>
      cy!.getElementById(n.id).position(neighbourPosition(i, local.nodes.length, landscape)),
    );
  }
}
function fit() {
  if (!cy || !cy.nodes().length || !canvas.value?.clientWidth || view.value !== 'graph') return;
  layoutNeighbours();
  cy.fit(undefined, localGraph.value ? (landscapeLayout ? 5 : 16) : 32);
  if (cy.zoom() > 1.5) {
    cy.zoom(1.5);
    cy.center();
  }
}
function resizeCanvas() {
  const box = canvas.value;
  if (!box || disposed || view.value !== 'graph' || !box.clientWidth || !box.clientHeight) return;
  const next = {width:box.clientWidth, height:box.clientHeight};
  const before = previousSize;
  previousSize = next;
  const pan = cy?.pan();
  cy?.resize();
  if (!manualViewport.value) {
    if (!compactCanvas.value && next.width < 900 && state.selectedId) centre.value = state.selectedId;
    compactCanvas.value = next.width < 900;
    fit();
  } else if (cy && pan && before.width && before.height) {
    cy.pan(centeredPan(pan,before,next));
  }
}
function scheduleResize() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(resizeCanvas);
}
function resetViewport() {
  manualViewport.value = false;
  resizeCanvas();
}
function zoomBy(scale:number) {
  if (!cy) return;
  manualViewport.value = true;
  cy.zoom({level:cy.zoom()*scale, renderedPosition:{x:cy.width()/2,y:cy.height()/2}});
}
function setCanvasMode(mode:Exclude<CanvasMode,'auto'>) {
  if(mode==='near')centre.value=state.selectedId||centre.value||loadedNote.value?.id||'';
  manualViewport.value=false;
  canvasMode.value=mode;
  hasLaidOut=false;
  resetViewport();
}
function revealIsolated(id:string) {
  setCanvasMode('all');
  select(id);
}

function rememberPositions() {
  if (localLayout) return;
  cy?.nodes().forEach((node) => {
    positionCache.delete(node.id());
    positionCache.set(node.id(), { ...node.position() });
  });
  while (positionCache.size > 2000) positionCache.delete(positionCache.keys().next().value!);
}
let timer: ReturnType<typeof setTimeout> | undefined;
let reviewTimer: ReturnType<typeof setTimeout> | undefined;
function refreshReview() {
  clearTimeout(reviewTimer);
  void model.review(reviewStatus.value, reviewSearch.value);
}
function searchReview() {
  clearTimeout(reviewTimer);
  reviewTimer = setTimeout(refreshReview, 300);
}
let resize: ResizeObserver | undefined, theme: MutationObserver | undefined;
function refresh() {
  clearTimeout(timer);
  void model.load();
}
function search() {
  clearTimeout(timer);
  timer = setTimeout(refresh, 300);
}
async function openPanel(name: string): Promise<boolean> {
  if (name === panel.value) return true;
  if (!await requestLeave() || disposed) return false;
  panel.value = name;
  if (name === 'model') {
    draft.value = undefined;
    initializeDraft();
  }
  if (name === 'review')
    void model
      .review(reviewStatus.value, reviewSearch.value)
      .catch((e) => (state.error = String(e)));
  return true;
}
function initializeDraft() {
  if (!state.settings) return;
  {
    const { version, apiKeyConfigured, ...settings } = state.settings;
    draft.value = {
      ...settings,
      outputFormat: settings.outputFormat || 'schema',
      expectedVersion: version,
    };
    baseline.value = JSON.stringify(draft.value);
    secret.value = '';
    clearKey.value = false;
    testMessage.value = '';
  }
}
watch(
  () => state.settings,
  () => {
    if (panel.value === 'model' && !draft.value) initializeDraft();
  },
);
function select(id: string) {
  model.select(id);
  if (id && (view.value==='list' || (localGraph.value && !cy?.getElementById(id).length)))
    centre.value=id;
  cy?.elements().unselect();
  cy?.nodes().removeClass('neighbor');
  if (id) cy?.getElementById(id).neighborhood('node').addClass('neighbor');
  if (id) cy?.getElementById(id).select();
}
function focus(depth: 1 | 2) {
  if (!node.value) return;
  centre.value=node.value.id;
  canvasMode.value='near';
  manualViewport.value=false;
  state.query.q = undefined;
  state.query.target = undefined;
  state.query.mode = 'all';
  state.query.focus = node.value.id;
  state.query.depth = depth;
  refresh();
}
function forwardOpenNote(id: string, line?: number) {
  emit('open-note', id, line);
}
function openSource(item: GraphEvidence) {
  emit('open-note', item.noteId, item.startLine);
}
function download(content: string, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function exportPng() {
  if (!cy) return;
  const a = document.createElement('a');
  a.href = cy.png({ bg: getComputedStyle(canvas.value!).backgroundColor, scale: 2 });
  a.download = 'knowledge-graph.png';
  a.click();
}
async function saveSettings() {
  if (!draft.value) return;
  const saved = await model.saveSettings({
    ...draft.value,
    ...(clearKey.value ? { apiKey: null } : secret.value ? { apiKey: secret.value } : {}),
  });
  if (saved) {
    secret.value = '';
    clearKey.value = false;
    draft.value.expectedVersion = saved.version;
    baseline.value = JSON.stringify(draft.value);
    testMessage.value = '设置已保存';
  }
}
async function renderGraph() {
  const current = ++renderGeneration;
  await nextTick();
  if (!canvas.value || view.value !== 'graph' || disposed) return;
  try {
    const { default: cytoscape } = await import('cytoscape');
    if (disposed || current !== renderGeneration || view.value !== 'graph') return;
    const color = getComputedStyle(canvas.value).color;
    const background = getComputedStyle(canvas.value).backgroundColor;
    const local = localGraph.value;
    const graph = projection.value;
    const elements = [
      ...(graph?.nodes || []).map((n, i) => ({
        data: {
          ...n,
          label: n.title,
          color:
            colorBy.value === 'community' && n.community
              ? Object.values(colors)[
                  Array.from(n.community).reduce((sum, c) => sum + c.charCodeAt(0), 0) %
                    Object.values(colors).length
                ]
              : colors[n.kind] || colors.note,
        },
        classes: i < 10 ? 'prominent' : '',
      })),
      ...(graph?.edges || []).map((e) => ({
        data: { ...e, label: e.label || '引用' },
        classes: e.kind === 'similarity' || e.status === 'suggested' ? 'suggested' : '',
      })),
    ];
    if (!cy) {
      cy = cytoscape({
        container: canvas.value,
        elements: [],
        minZoom: 0.1,
        maxZoom: 4,
        layout: { name: 'preset' },
        style: [
          {
            selector: 'node',
            style: {
              label: '',
              'background-color': 'data(color)',
              color,
              'font-size': 11,
              'text-valign': 'bottom',
              'text-margin-y': 7,
              'text-max-width': '110px',
              'text-wrap': 'ellipsis',
              width: 23,
              height: 23,
            },
          },
          {
            selector: 'node.prominent, node.neighbor, node:selected, node:active',
            style: { label: 'data(label)' },
          },
          {
            selector: 'node.local',
            style: { 'font-size': 13, 'text-max-width': '88px', 'text-background-padding': '2px',
              'text-background-color': background,'text-background-opacity':0.96 },
          },
          {selector:'node.origin',style:{'border-width':3,'border-color':'#527ada','width':30,'height':30}},
          {
            selector: 'edge',
            style: {
              width: 1,
              'line-color': '#91a1b4',
              opacity: 0.5,
              'target-arrow-color': '#91a1b4',
              'target-arrow-shape': 'triangle',
              'curve-style': 'bezier',
            },
          },
          {
            selector: 'edge[kind = "cooccurs"], edge[kind = "similarity"]',
            style: { 'target-arrow-shape': 'none' },
          },
          {
            selector: 'edge.suggested',
            style: { 'line-style': 'dashed' },
          },
          {
            selector: ':selected',
            style: { 'border-width': 3, 'border-color': '#d5a15c', opacity: 1 },
          },
          {
            selector: 'edge:selected',
            style: { label: 'data(label)', color, 'font-size': 11, width: 2 },
          },
        ],
      });
      cy.on('tap', 'node, edge', (e) => select(e.target.id()));
      cy.on('dragpan scrollzoom pinchzoom', () => {manualViewport.value=true});
      cy.on('tap', (e) => {
        if (e.target === cy) select('');
      });
    }
    rememberPositions();
    const upcoming = JSON.stringify(graph?.nodes.map(n=>n.id) ?? []);
    const changed = layoutKey !== upcoming || localLayout !== !!local;
    if (localLayout !== !!local) {
      hasLaidOut = false;
      manualViewport.value=false;
    }
    localLayout=!!local;
    layoutKey=upcoming;
    const oldIds = new Set(cy.nodes().map((n) => n.id()));
    const zoom = cy.zoom(),
      pan = cy.pan();
    cy.batch(() => {
      const ids = new Set(elements.map((e) => e.data.id));
      cy!
        .elements()
        .filter((e) => !ids.has(e.id()))
        .remove();
      for (const element of elements) {
        const old = cy!.getElementById(element.data.id);
        if (old.length) {
          old.data(element.data);
          old.toggleClass('suggested', element.classes === 'suggested');
          old.toggleClass('prominent', element.classes === 'prominent');
        } else cy!.add(element);
      }
      cy!.nodes().toggleClass('local',!!local).removeClass('origin');
      if (local) cy!.getElementById(local.root.id).addClass('origin');
    });
    if (local) {
      layoutNeighbours(changed);
    } else if (!hasLaidOut && cy.nodes().length) {
      cy.layout({ name: 'cose', animate: false, fit:false, nodeDimensionsIncludeLabels:true,
        idealEdgeLength:()=>90,componentSpacing:70, padding: 36 }).run();
      hasLaidOut = true;
    } else {
      const placed = new Set(oldIds);
      const added = cy.nodes().filter((n) => !oldIds.has(n.id()));
      // Restore returning nodes before placing genuinely new content.
      added.forEach((node) => {
        const cached = positionCache.get(node.id());
        if (cached) {
          node.position(cached);
          placed.add(node.id());
        }
      });
      const anchors = cy.nodes().filter((node) => placed.has(node.id()));
      const center = anchors.length
        ? {
            x:
              anchors.reduce((sum, node) => sum + (node as NodeSingular).position('x'), 0) /
              anchors.length,
            y:
              anchors.reduce((sum, node) => sum + (node as NodeSingular).position('y'), 0) /
              anchors.length,
          }
        : { x: (cy.width() / 2 - pan.x) / zoom, y: (cy.height() / 2 - pan.y) / zoom };
      let unconnected = 0;
      added.forEach((node, index) => {
        if (placed.has(node.id())) return;
        const neighbors = node.neighborhood('node').filter((neighbor) => placed.has(neighbor.id()));
        const origin = neighbors.length
          ? {
              x:
                neighbors.reduce(
                  (sum, neighbor) => sum + (neighbor as NodeSingular).position('x'),
                  0,
                ) / neighbors.length,
              y:
                neighbors.reduce(
                  (sum, neighbor) => sum + (neighbor as NodeSingular).position('y'),
                  0,
                ) / neighbors.length,
            }
          : center;
        const ordinal = neighbors.length ? index + 1 : ++unconnected;
        const angle = ordinal * Math.PI * (3 - Math.sqrt(5));
        const radius = neighbors.length ? 48 + (index % 3) * 13 : 42 * Math.sqrt(ordinal);
        node.position({
          x: origin.x + Math.cos(angle) * radius,
          y: origin.y + Math.sin(angle) * radius,
        });
        placed.add(node.id());
      });
      cy.zoom(zoom);
      cy.pan(pan);
    }
    rememberPositions();
    cy.style().selector('node').style('color', color).update();
    cy.style().selector('node.local').style('text-background-color',background).update();
    if (state.selectedId) cy.getElementById(state.selectedId).select();
    if (!manualViewport.value) fit();
    graphError.value = '';
  } catch {
    graphError.value = '画布加载失败，可使用列表继续探索。';
  }
}
watch([() => state.result,projection], () => {
  const next = JSON.stringify(state.resultQuery);
  if(next!==resultKey) {
    resultKey=next;
    manualViewport.value=false;
    if (!state.selectedId && !state.resultQuery?.focus) centre.value='';
    if(!state.resultQuery?.focus) canvasMode.value='auto';
    scheduleResize();
  }
  void renderGraph();
});
watch(view, () => {
  if (view.value === 'list') rememberPositions();
  else {scheduleResize();void renderGraph();}
});
function screen() {
  mobile.value = window.innerWidth < 800;
  scheduleResize();
}
onMounted(() => {
  screen();
  resizeCanvas();
  window.addEventListener('resize', screen);
  const startPanel = props.initialPanel;
  if (props.initialFocus) state.query.focus = props.initialFocus;
  if (graphLocation.value?.graphView === 'notes' || startPanel === 'notes') state.query.view = 'notes';
  emit('ready');
  void model.initialize().then(() => {
    if (disposed) return;
    model.startPolling();
    if (startPanel && !['knowledge','notes'].includes(startPanel)) void selectHostedMenu(startPanel);
  });
  resize = new ResizeObserver(scheduleResize);
  if (canvas.value) resize.observe(canvas.value);
  theme = new MutationObserver(() => void renderGraph());
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
});
onBeforeUnmount(() => {
  disposed = true;
  renderGeneration++;
  clearTimeout(timer);
  clearTimeout(reviewTimer);
  cancelAnimationFrame(frame);
  resize?.disconnect();
  theme?.disconnect();
  window.removeEventListener('resize', screen);
  cy?.destroy();
  model.dispose();
});
</script>
<template>
  <section class="graph-workspace" aria-label="知识图谱" :class="{'graph-hosted':hostedNavigation,'graph-tools-open':expandedTools}">
    <header class="graph-header">
      <ASpace :size="12" align="center">
        <AButton type="text" class="graph-back" @click="emit('back')"
          ><Icon name="back" :size="16" />返回</AButton
        >
        <div class="graph-heading">
          <h1 id="graph-title">知识图谱</h1>
          <span>让资料中的联系清晰可见</span>
        </div>
        <ATag
          class="graph-mode-tag"
          :bordered="false"
          :color="state.status?.provider === 'none' ? 'default' : 'blue'"
          >{{ state.status?.provider === 'none' ? '基础分析' : '模型增强' }}</ATag
        >
      </ASpace>
      <AButton
        class="graph-status-pill"
        type="text"
        :aria-label="`后台分析：${statusText}，${state.status?.pending || 0} 待处理`"
        @click="openPanel('tasks')"
      >
        <ABadge :status="statusKind" /><span>{{ statusText }}</span
        ><ATag v-if="state.status?.pending" :bordered="false"
          >{{ state.status.pending }} 待处理</ATag
        ><Icon name="forward" :size="12" />
      </AButton>
    </header>
    <div class="graph-compact-controls">
      <button type="button" :aria-expanded="expandedTools" @click="expandedTools = !expandedTools">
        <Icon name="filter" :size="16" />{{ expandedTools ? '收起工具' : '更多工具' }}
      </button>
      <span v-if="!expandedTools">{{state.result?.nodes.length || 0}} 个节点 · {{state.result?.edges.length || 0}} 条关系</span>
      <button type="button" @click="openMap" :disabled="state.busy">手工关系</button>
    </div>
    <nav class="graph-toolbar" aria-label="图谱工具栏">
      <ASegmented
        v-if="!hostedNavigation"
        :value="state.query.view || 'knowledge'"
        :options="[
          { label: '知识', value: 'knowledge' },
          { label: '笔记', value: 'notes' },
        ]"
        role="group"
        aria-label="图谱类型"
        @change="changeGraphView"
      />
      <AInputSearch
        v-model:value="state.query.q"
        type="search"
        class="graph-search"
        aria-label="搜索图谱"
        placeholder="搜索概念、实体或笔记"
        allow-clear
        @change="search"
        @search="refresh"
      />
      <AButton class="graph-filter-trigger" aria-label="筛选" @click="openPanel('filters')"
        ><Icon name="settings" :size="15" /><span class="graph-action-label">筛选</span></AButton
      >
      <ADivider type="vertical" class="graph-toolbar-divider" />
      <ASegmented
        :value="view"
        :options="[
          { label: '画布', value: 'graph' },
          { label: '列表', value: 'list' },
        ]"
        role="group"
        aria-label="显示方式"
        @change="changeDisplayView"
      />
      <AButton v-if="!hostedNavigation && !mobile" @click="openPanel('review')"
        >审核<ATag v-if="state.status?.suggested" :bordered="false" color="blue">{{
          state.status.suggested
        }}</ATag></AButton
      >
      <ADropdown v-if="!hostedNavigation" :trigger="['click']" placement="bottomRight">
        <AButton class="graph-more-trigger" aria-label="更多图谱操作"
          ><Icon name="more" :size="18" /><span class="graph-action-label">更多</span></AButton
        >
        <template #overlay
          ><AMenu @click="({ key }) => openPanel(String(key))"
            ><AMenuItem v-if="mobile" key="review"
              ><Icon name="check" :size="15" />关系审核</AMenuItem
            ><AMenuItem key="views"><Icon name="star" :size="15" />视图与导出</AMenuItem
            ><AMenuItem key="ask"><Icon name="help" :size="15" />图谱问答</AMenuItem
            ><AMenuItem key="model"><Icon name="plug" :size="15" />模型设置</AMenuItem></AMenu
          ></template
        >
      </ADropdown>
    </nav>
    <div class="graph-summary" role="status" aria-live="polite">
      <ASpace :size="12"
        ><span>{{
          state.loading ? '正在更新图谱…' : `${state.result?.nodes.length || 0} 个节点`
        }}</span
        ><span v-if="!state.loading">{{ state.result?.edges.length || 0 }} 条关系</span
        ><ATag v-if="state.result?.truncated" :bordered="false" color="gold">有限子图</ATag></ASpace
      >
      <ASpace :size="4"
        ><AButton
          v-if="state.query.focus || state.query.target"
          size="small"
          type="link"
          @click="
            state.query.focus = undefined;
            state.query.target = undefined;
            refresh();
          "
          >清除局部 / 路径</AButton
        ><ATooltip title="重新读取当前图谱"
          ><AButton size="small" type="text" :loading="state.loading" @click="refresh"
            ><Icon name="refresh" :size="14" />刷新</AButton
          ></ATooltip
        ></ASpace
      >
    </div>
    <div v-if="provenance" class="graph-provenance">
      <span>本次加载 · {{ provenance }}</span>
      <button type="button" :disabled="state.busy" @click="openMap">{{ anchorNote ? '从这篇笔记探索关系' : '进入手工关系' }}</button>
    </div>
    <details v-if="state.result?.truncated && view==='list'" class="graph-explanation">
      <summary>有限子图的显示范围</summary>
      范围内共 {{state.result.totalNodes}} 个节点、{{state.result.totalEdges}} 条关系。
      最多展示 120 条关系，可通过筛选或局部探索聚焦内容。
    </details>
    <AAlert v-if="state.error" class="graph-notice" type="error" show-icon :message="state.error"
      ><template #action
        ><AButton size="small" type="link" @click="refresh">重试</AButton></template
      ></AAlert
    >
    <AAlert
      v-if="similarityNotice"
      class="graph-notice"
      type="info"
      show-icon
      :message="similarityNotice"
    />
    <div class="graph-body" :class="{ 'has-inspector': !!state.selectedId && !mobile }">
      <main class="graph-main">
        <ACard v-show="view === 'graph'" class="graph-canvas-card" :body-style="{ padding: 0 }">
          <div class="graph-canvas-wrap">
            <div class="graph-canvas-tools ui-toolbar">
              <ASpace :size="2"
                ><ATooltip title="放大"
                  ><AButton
                    size="small"
                    type="text"
                    aria-label="放大"
                    @click="zoomBy(1.25)"
                    ><Icon name="plus" :size="16" /></AButton></ATooltip
                ><ATooltip title="缩小"
                  ><AButton
                    size="small"
                    type="text"
                    aria-label="缩小"
                    @click="zoomBy(1/1.25)"
                    >−</AButton
                  ></ATooltip
                ><ADivider type="vertical" /><AButton
                  size="small"
                  :type="manualViewport ? 'primary' : 'text'"
                  @click="resetViewport"
                  >适应画布</AButton
                ></ASpace
              >
              <div v-if="nearby" class="graph-projection" role="group" aria-label="画布展示范围">
                <button type="button" :aria-pressed="displayMode==='near'" @click="setCanvasMode('near')">{{state.selectedId?'选中项附近':loadedNote?'当前笔记附近':'一层关系'}}</button>
                <button type="button" :aria-pressed="displayMode==='core'" @click="setCanvasMode('core')">核心关系</button>
                <button type="button" :aria-pressed="displayMode==='all'" @click="setCanvasMode('all')">全图</button>
              </div>
            </div>
            <div v-if="projection?.nodes.length" class="graph-focus-label">
              <span v-if="edge" :title="edge.label">{{nodeTitle(edge.source)}} → {{nodeTitle(edge.target)}}</span>
              <span v-else-if="canvasHint" :title="canvasHint.title">{{canvasHint.title}}</span>
              <span v-else>{{ displayMode==='core'?'核心关系':'当前结果' }} · {{projection.nodes.length}} 个节点</span>
              <span v-if="localGraph">一层关系 · {{localGraph.nodes.length-1}} / {{localGraph.total}}</span>
              <button v-if="canvasHint?.kind==='note'&&!edge" type="button" class="graph-source-link" :title="canvasHint.relativePath" @click="forwardOpenNote(canvasHint.id)">打开原文</button>
              <button v-else-if="pinnedEvidence" type="button" class="graph-source-link" :title="pinnedEvidence.relativePath" @click="openSource(pinnedEvidence)">来源 · {{pinnedEvidence.title}}</button>
            </div>
            <div
              ref="canvas"
              class="graph-canvas"
              role="region"
              aria-label="知识关系画布，使用列表可键盘浏览"
            />
            <details v-if="core?.isolated.length" class="graph-isolated">
              <summary>当前结果中未连接的节点 · {{core.isolated.length}}</summary>
              <div><button v-for="item in core.isolated" :key="item.id" type="button" @click="revealIsolated(item.id)">{{item.title}}</button></div>
            </details>
            <details class="graph-explanation">
              <summary>图例与说明</summary>
              <p v-if="displayMode==='core'">按当前关系数选取相连节点，最多展示 24 个。完整结果可在全图或列表中查看。</p>
              <p v-if="localGraph">当前展示起点及最多 6 个直接相邻节点。切换到列表可浏览本次加载的全部资料。</p>
              <p v-if="state.result?.truncated">范围内共 {{state.result.totalNodes}} 个节点、{{state.result.totalEdges}} 条关系。最多展示 120 条关系，可通过筛选或局部探索聚焦内容。</p>
              <div class="graph-legend">
              <span
                v-for="kind in colorBy === 'type' ? ['note', ...graphEntityKinds] : []"
                :key="kind"
                ><i :style="{ background: colors[kind] }" />{{ labels[kind] }}</span
              ><span
                >{{
                  colorBy === 'community' ? '按关系分组着色 · ' : ''
                }}虚线表示候选或相似线索</span
              >
            </div>
            </details>
            <AAlert
              v-if="graphError"
              class="graph-canvas-error"
              type="warning"
              show-icon
              :message="graphError"
            />
          </div>
        </ACard>
        <ACard v-if="view === 'list'" class="graph-list-card" :body-style="{ padding: '0 16px' }">
          <div class="graph-note-list" aria-label="图谱节点列表">
            <AList
              :data-source="state.result?.nodes || []"
              :loading="state.loading"
              :locale="{ emptyText: '暂无匹配节点' }"
            >
              <template #renderItem="{ item }"
                ><AListItem
                  ><AButton
                    type="text"
                    block
                    class="graph-node-select"
                    :aria-pressed="item.id === state.selectedId"
                    @click="select(item.id)"
                    ><span class="graph-node-dot" :style="{ background: colors[item.kind] }" /><span
                      class="graph-node-copy"
                      ><strong>{{ item.title }}</strong
                      ><span>{{
                        item.relativePath || `${item.sourceCount} 份来源资料`
                      }}</span></span
                    ><ATag :bordered="false">{{ labels[item.kind] }}</ATag
                    ><Icon name="forward" :size="14" /></AButton></AListItem
              ></template>
            </AList>
            <template v-if="state.result?.edges.length"
              ><ADivider orientation="left">关系</ADivider
              ><AList size="small" :data-source="state.result.edges"
                ><template #renderItem="{ item }"
                  ><AListItem
                    ><AButton
                      class="graph-relation-select"
                      type="text"
                      block
                      @click="select(item.id)"
                      ><span>{{ nodeTitle(item.source) }}</span
                      ><ATag :bordered="false">{{ item.label }}</ATag
                      ><span>{{ nodeTitle(item.target) }}</span></AButton
                    ></AListItem
                  ></template
                ></AList
              ></template
            >
          </div>
        </ACard>
        <AEmpty
          v-if="state.result && !state.result.nodes.length && view === 'graph'"
          class="graph-empty"
          description="暂无匹配内容，可调整搜索或筛选条件。"
        />
      </main>
      <aside v-if="state.selectedId && !mobile" class="graph-details">
        <ACard size="small"
          ><GraphInspectorContent
            :node="node"
            :edge="edge"
            :nodes="state.result?.nodes || []"
            :busy="state.busy"
            @close="select('')"
            @focus="focus"
            @open="forwardOpenNote"
            @select="select"
            @command="model.command($event)"
        /></ACard>
      </aside>
    </div>
    <GraphOverlay
      ref="overlayRef"
      :show="!!panel"
      :title="title"
      :description="panelDescription"
      :busy="state.busy"
      :dirty="dirty"
      :width="620"
      @update:show="panel = ''"
    >
      <div class="graph-panel">
        <AForm
          name="graph-filter"
          :model="state.query"
          v-if="panel === 'filters'"
          layout="vertical"
          :required-mark="false"
          class="graph-form"
        >
          <AFormItem label="目录"
            ><DirectoryTreeSelect
              :value="state.query.folder || ''"
              :folders="folderOptions"
              label="目录"
              @update:value="
                (value) => {
                  state.query.folder = value || undefined;
                  refresh();
                }
              "
          /></AFormItem>
          <div class="graph-form-columns">
            <AFormItem name="nodeKinds" label="节点类型"
              ><ASelect
                v-model:value="state.query.nodeKinds"
                aria-label="节点类型"
                mode="multiple"
                :options="nodeTypeOptions"
                placeholder="全部类型"
                :max-tag-count="'responsive'"
                allow-clear
                @change="refresh" /></AFormItem
            ><AFormItem name="edgeKinds" label="关系类型"
              ><ASelect
                v-model:value="state.query.edgeKinds"
                aria-label="关系类型"
                mode="multiple"
                :options="relationTypeOptions"
                placeholder="全部关系"
                :max-tag-count="'responsive'"
                allow-clear
                @change="refresh"
            /></AFormItem>
          </div>
          <AFormItem label="关系线索"
            ><ASpace direction="vertical" :size="12"
              ><ACheckbox v-model:checked="state.query.includeSuggested" @change="refresh"
                >显示待审核候选</ACheckbox
              ><ACheckbox v-model:checked="state.query.includeSimilarity" @change="refresh"
                >显示语义相似（向量）</ACheckbox
              ><ACheckbox
                :checked="state.query.mode === 'orphans'"
                @update:checked="
                  (checked) => {
                    state.query.mode = checked ? 'orphans' : 'all';
                    refresh();
                  }
                "
                >仅孤立节点</ACheckbox
              ></ASpace
            ></AFormItem
          >
          <AFormItem
            v-if="state.query.includeSimilarity"
            name="similarityThreshold"
            label="最低语义相似度"
            extra="余弦分数越高，内容越相近。每篇笔记保留最相近的少量连接。"
          >
            <div class="graph-slider-row">
              <ASlider
                v-model:value="similarityThreshold"
                aria-label="最低语义相似度"
                aria-label-for-handle="最低语义相似度"
                :min="0"
                :max="1"
                :step="0.05"
                @after-change="refresh"
              />
              <ATag :bordered="false">{{ similarityThreshold.toFixed(2) }}</ATag>
            </div>
          </AFormItem>
          <AFormItem name="minConfidence" label="最低置信度"
            ><div class="graph-slider-row">
              <ASlider
                v-model:value="state.query.minConfidence"
                aria-label="最低置信度"
                aria-label-for-handle="最低置信度"
                :min="0"
                :max="1"
                :step="0.05"
                @after-change="refresh"
              /><ATag :bordered="false"
                >{{ Math.round((state.query.minConfidence || 0) * 100) }}%</ATag
              >
            </div></AFormItem
          >
          <ACollapse ghost
            ><ACollapsePanel key="path" header="路径与范围"
              ><AFormItem name="colorBy" label="节点颜色"
                ><ASelect
                  v-model:value="colorBy"
                  aria-label="节点颜色"
                  :options="[
                    { value: 'type', label: '按类型' },
                    { value: 'community', label: '按关系分组' },
                  ]"
                  @change="renderGraph"
              /></AFormItem>
              <div class="graph-form-columns">
                <AFormItem name="focus" label="起点"
                  ><ASelect
                    v-model:value="state.query.focus"
                    aria-label="起点"
                    :options="availableNodeOptions"
                    show-search
                    option-filter-prop="label"
                    allow-clear
                    placeholder="选择起点" /></AFormItem
                ><AFormItem name="target" label="终点"
                  ><ASelect
                    v-model:value="state.query.target"
                    aria-label="终点"
                    :options="availableNodeOptions"
                    show-search
                    option-filter-prop="label"
                    allow-clear
                    placeholder="选择终点"
                /></AFormItem>
              </div>
              <ASpace align="end" wrap
                ><AFormItem name="limit" label="节点上限" class="graph-inline-form-item"
                  ><AInputNumber
                    v-model:value="state.query.limit"
                    aria-label="节点上限"
                    :min="1"
                    :max="1000"
                    :precision="0"
                    @change="refresh" /></AFormItem
                ><AButton type="primary" @click="refresh">查找路径</AButton></ASpace
              ></ACollapsePanel
            ></ACollapse
          >
        </AForm>
        <template v-else-if="panel === 'tasks'">
          <div class="graph-task-heading">
            <ABadge :status="statusKind" :text="statusText" /><span
              >{{ state.status?.completed || 0 }} / {{ state.status?.total || 0 }} 份资料</span
            >
          </div>
          <AProgress
            :percent="progressPercent"
            :status="
              state.status?.failed
                ? 'exception'
                : state.status?.state === 'running'
                  ? 'active'
                  : 'normal'
            "
          />
          <ASpace wrap
            ><ATag :bordered="false" :color="state.status?.automatic ? 'green' : 'default'"
              >自动更新{{ state.status?.automatic ? '开启' : '关闭' }}</ATag
            ><ATag :bordered="false" :color="state.status?.modelReady ? 'blue' : 'default'">{{
              state.status?.modelReady ? '模型已配置' : '基础分析可用'
            }}</ATag></ASpace
          >
          <ASpace wrap
            ><AButton :disabled="state.busy" @click="model.job('pause')">暂停</AButton
            ><AButton type="primary" :disabled="state.busy" @click="model.job('resume')"
              >继续</AButton
            ><AButton :disabled="state.busy" @click="model.job('retry')">重试失败</AButton
            ><AButton :disabled="state.busy" @click="model.job('rebuild')">重建索引</AButton
            ><AButton type="text" danger :disabled="state.busy" @click="model.job('cancel')"
              >取消任务</AButton
            ></ASpace
          >
          <ACollapse v-if="state.status?.errors.length" ghost
            ><ACollapsePanel
              v-for="error in state.status.errors"
              :key="error.noteId"
              :header="error.title"
              ><AAlert type="warning" show-icon :message="graphTaskErrorLabel(error.code)" />
              <p class="graph-diagnostic">
                诊断代码：<code>{{ error.code }}</code>
              </p></ACollapsePanel
            ></ACollapse
          >
          <AAlert
            type="info"
            show-icon
            message="重建会保留人工决定与已保存视图，后台任务无需保持此窗口开启。"
          />
        </template>
        <AForm
          name="graph-model"
          :model="modelDraft"
          v-else-if="panel === 'model' && draft"
          layout="vertical"
          :required-mark="false"
          :disabled="state.busy || !!state.settings?.managed"
          class="graph-form"
        >
          <p v-if="state.settings?.managed">当前模型由「设置 → AI 设置」管理。启用私人目录时，独立配置的远程图谱会暂停外发。</p>
          <AFormItem name="provider" label="提供方"
            ><ASelect
              v-model:value="modelDraft.provider"
              aria-label="提供方"
              :options="providerOptions"
          /></AFormItem>
          <template v-if="modelDraft.provider !== 'none'">
            <AFormItem
              name="baseUrl"
              label="服务地址"
              help="填写 DooKnow 服务器能够访问的基础地址。"
              ><AInput
                v-model:value="modelDraft.baseUrl"
                aria-label="服务地址"
                placeholder="http://127.0.0.1:11434"
            /></AFormItem>
            <AFormItem name="model" label="模型名称"
              ><AInput
                v-model:value="modelDraft.model"
                aria-label="模型名称"
                placeholder="输入已经安装或可用的模型"
            /></AFormItem>
            <AFormItem name="apiKey" label="API 密钥"
              ><AInputPassword
                v-model:value="secret"
                aria-label="API 密钥"
                autocomplete="new-password"
                :placeholder="state.settings?.apiKeyConfigured ? '已配置，留空保留' : '选填'"
              /><AFormItemRest
                ><ACheckbox
                  v-if="state.settings?.apiKeyConfigured"
                  v-model:checked="clearKey"
                  class="graph-clear-key"
                  >清除已保存密钥</ACheckbox
                ></AFormItemRest
              ></AFormItem
            >
            <AFormItem
              ><ACheckbox v-model:checked="modelDraft.remoteContentAllowed"
                >允许将笔记内容发送到非本机模型服务</ACheckbox
              >
              <p class="graph-field-help">
                测试连接使用合成文本；密钥仅加密保存在本机。
              </p></AFormItem
            >
          </template>
          <AFormItem name="automatic" label="自动分析内容变化"
            ><ASwitch
              v-model:checked="modelDraft.automatic"
              aria-label="自动分析内容变化"
              checked-children="开启"
              un-checked-children="关闭"
          /></AFormItem>
          <ACollapse ghost
            ><ACollapsePanel key="advanced" header="高级参数"
              ><AFormItem name="outputFormat" label="结构化输出"
                ><ASelect
                  v-model:value="modelDraft.outputFormat"
                  aria-label="结构化输出"
                  :options="[
                    { value: 'schema', label: 'JSON Schema（默认）' },
                    { value: 'json', label: 'JSON 模式（兼容服务）' },
                  ]"
              /></AFormItem>
              <div class="graph-form-columns">
                <AFormItem name="timeoutMs" label="超时（毫秒）"
                  ><AInputNumber
                    v-model:value="modelDraft.timeoutMs"
                    aria-label="超时（毫秒）"
                    :min="100"
                    :max="120000"
                    :step="1000"
                    :precision="0" /></AFormItem
                ><AFormItem name="maxInputCharacters" label="单次输入字符上限"
                  ><AInputNumber
                    v-model:value="modelDraft.maxInputCharacters"
                    aria-label="单次输入字符上限"
                    :min="100"
                    :max="50000"
                    :step="1000"
                    :precision="0"
                /></AFormItem></div></ACollapsePanel
          ></ACollapse>
          <ADivider /><ASpace wrap
            ><AButton type="primary" :loading="state.busy" @click="saveSettings">保存设置</AButton
            ><AButton
              :disabled="dirty || state.busy"
              @click="
                model
                  .testSettings()
                  .then(
                    (value) =>
                      (testMessage = value
                        ? value.ok
                          ? '连接成功'
                          : '连接未成功，请检查服务地址、模型名称与发送许可。'
                        : ''),
                  )
              "
              >测试已保存连接</AButton
            ></ASpace
          >
          <p v-if="testMessage" class="graph-feedback" role="status">{{ testMessage }}</p>
        </AForm>
        <template v-else-if="panel === 'model'"
          ><AEmpty description="正在读取模型配置…" /><AButton @click="model.initialize()"
            >重新加载配置</AButton
          ></template
        >
        <template v-else-if="panel === 'review'">
          <div class="graph-review-toolbar">
            <label for="graph-review-status" class="sr-only">审核状态</label>
            <ASelect
              id="graph-review-status"
              v-model:value="reviewStatus"
              aria-label="审核状态"
              :options="[
                { value: 'suggested', label: '待审核' },
                { value: 'accepted', label: '已确认' },
                { value: 'ignored', label: '已忽略' },
              ]"
              @change="refreshReview"
            /><AInputSearch
              v-model:value="reviewSearch"
              type="search"
              aria-label="搜索审核关系"
              placeholder="搜索实体或关系"
              allow-clear
              @change="searchReview"
              @search="refreshReview"
            />
          </div>
          <AList
            :loading="state.reviewLoading"
            :data-source="state.reviews"
            :locale="{ emptyText: '当前没有此类关系' }"
            class="graph-review-list"
          >
            <template #renderItem="{ item }"
              ><AListItem
                ><ACard class="graph-review" size="small"
                  ><template #title
                    ><span
                      >{{ item.source.name }}<span class="graph-inline-arrow">→</span
                      >{{ item.target.name }}</span
                    ></template
                  ><template #extra
                    ><ATag :bordered="false" color="blue"
                      >置信分 {{ Math.round(item.confidence * 100) }}%</ATag
                    ></template
                  ><AForm
                    :name="'graph-review-' + item.id"
                    :model="{ predicate: edits[item.id] }"
                    layout="vertical"
                    :required-mark="false"
                    ><AFormItem name="predicate" label="关系"
                      ><AInput
                        v-model:value="edits[item.id]"
                        aria-label="关系"
                        :placeholder="item.predicate" /></AFormItem
                  ></AForm>
                  <div v-for="ev in item.evidence" :key="ev.id" class="graph-evidence">
                    <blockquote>{{ ev.quote }}</blockquote>
                    <AButton type="link" size="small" @click="openSource(ev)"
                      >{{ ev.title }} · L{{ ev.startLine }}</AButton
                    >
                  </div>
                  <ASpace wrap
                    ><AButton
                      type="primary"
                      size="small"
                      :disabled="state.busy"
                      @click="
                        model.command({
                          action: 'review',
                          id: item.id,
                          decision: 'accept',
                          predicate: edits[item.id] || item.predicate,
                        })
                      "
                      >确认 / 保存</AButton
                    ><AButton
                      size="small"
                      :disabled="state.busy"
                      @click="model.command({ action: 'review', id: item.id, decision: 'ignore' })"
                      >忽略</AButton
                    ><AButton
                      v-if="reviewStatus !== 'suggested'"
                      size="small"
                      type="text"
                      :disabled="state.busy"
                      @click="model.command({ action: 'review', id: item.id, decision: 'reset' })"
                      >恢复候选</AButton
                    ></ASpace
                  ></ACard
                ></AListItem
              ></template
            >
          </AList>
          <AButton
            v-if="state.reviewHasMore"
            block
            :loading="state.reviewLoading"
            @click="model.review(reviewStatus, reviewSearch, true)"
            >加载更多关系</AButton
          >
        </template>
        <template v-else-if="panel === 'views'">
          <AForm name="graph-view" :model="{ viewName }" layout="vertical" :required-mark="false"
            ><AFormItem name="viewName" label="保存当前视图"
              ><ASpace class="graph-save-view" :size="8"
                ><AInput
                  v-model:value="viewName"
                  aria-label="保存当前视图"
                  :maxlength="80"
                  placeholder="为当前探索命名"
                /><AButton
                  type="primary"
                  :disabled="!viewName.trim() || state.busy"
                  @click="
                    model
                      .command({ action: 'save-view', name: viewName, query: state.query })
                      .then((saved) => {
                        if (saved) viewName = '';
                      })
                  "
                  >保存视图</AButton
                ></ASpace
              ></AFormItem
            ></AForm
          >
          <AList
            :data-source="state.user.views"
            :locale="{ emptyText: '尚未保存视图' }"
            size="small"
            ><template #renderItem="{ item }"
              ><AListItem
                ><AButton
                  type="link"
                  @click="
                    state.query = JSON.parse(JSON.stringify(item.query));
                    refresh();
                    panel = '';
                  "
                  >{{ item.name }}</AButton
                ><template #actions
                  ><AButton
                    type="text"
                    danger
                    size="small"
                    :disabled="state.busy"
                    @click="model.command({ action: 'delete-view', id: item.id })"
                    >删除</AButton
                  ></template
                ></AListItem
              ></template
            ></AList
          >
          <ADivider orientation="left">导出</ADivider
          ><ASpace wrap
            ><AButton
              :disabled="!state.result"
              @click="
                download(
                  JSON.stringify(state.result, null, 2),
                  'knowledge-graph.json',
                  'application/json',
                )
              "
              ><Icon name="download" :size="15" />导出当前 JSON</AButton
            ><AButton :disabled="!cy" @click="exportPng"
              ><Icon name="image" :size="15" />导出画布 PNG</AButton
            ></ASpace
          >
          <p class="graph-field-help">只导出当前可见、已授权的图谱结果。</p>
        </template>
        <template v-else-if="panel === 'ask'">
          <AAlert
            type="info"
            show-icon
            :message="`根据${node?.title ? '「' + node.title + '」' : '问题命中的资料'}中的原文证据回答`"
          />
          <AForm
            name="graph-question"
            :model="{ question }"
            layout="vertical"
            :required-mark="false"
            ><AFormItem name="question" label="问题"
              ><ATextarea
                v-model:value="question"
                aria-label="问题"
                :auto-size="{ minRows: 3, maxRows: 6 }"
                :maxlength="2000"
                show-count
                placeholder="这些概念之间有什么联系？" /></AFormItem
            ><AButton type="primary" :disabled="state.busy || !question.trim()" @click="continueInAssistant">
              {{questionNotes.length?'在知识助手核对原文（'+questionNotes.length+'）':'在知识助手预览全库检索'}}
            </AButton>
            <div v-if="state.settings && state.settings.provider!=='none'" class="graph-legacy-ask">
              <small>沿用图谱原模型 · {{state.settings.provider}} · {{state.settings.model}}，单独发送</small>
              <AButton :loading="state.busy" :disabled="!question.trim()" @click="model.ask(question)">提问</AButton>
            </div>
            </AForm
          >
          <AAlert
            v-if="!state.settings || state.settings.provider === 'none'"
            type="warning"
            show-icon
            message="可使用知识助手统一核对模型、范围和用量。仅独立图谱问答需要另外配置模型。"
            ><template #action
              ><AButton type="link" size="small" @click="openPanel('model')"
                >模型设置</AButton
              ></template
            ></AAlert
          >
          <template v-if="state.answer"
            ><ACard size="small" title="回答"
              ><p class="graph-answer">{{ state.answer.answer }}</p></ACard
            ><ADivider orientation="left">引用来源</ADivider
            ><ACard
              v-for="ev in state.answer.evidence.filter((e) =>
                state.answer?.citations.includes(e.id),
              )"
              :key="ev.id"
              size="small"
              class="graph-evidence-card"
              ><blockquote>{{ ev.quote }}</blockquote>
              <AButton type="link" size="small" @click="openSource(ev)"
                >{{ ev.title }} · L{{ ev.startLine }}–{{ ev.endLine }}</AButton
              ></ACard
            ></template
          >
        </template>
        <AAlert v-if="state.error" type="error" show-icon :message="state.error" />
      </div>
    </GraphOverlay>
    <GraphOverlay
      :show="mobile && !!state.selectedId && !panel"
      title="图谱详情"
      kind="drawer"
      :width="380"
      @update:show="select('')"
    >
      <AButton block :disabled="state.busy" @click="openPanel('ask')">图谱问答</AButton>
      <GraphInspectorContent
        :node="node"
        :edge="edge"
        :nodes="state.result?.nodes || []"
        :busy="state.busy"
        @close="select('')"
        @focus="focus"
        @open="forwardOpenNote"
        @select="select"
        @command="model.command($event)"
    /></GraphOverlay>
  </section>
</template>
