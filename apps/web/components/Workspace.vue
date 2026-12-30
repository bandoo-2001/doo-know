<script setup lang="ts">
import { startVisiblePoll } from '../visible-poll';
import type { CapturedText } from '../ai';
import { appendAtHeading, type PrepareInsertion } from './ai/assistant-writing';
import type { AiCitation, AiOrganization, AiLaunch } from '../../../shared/ai-contracts';
import { asyncPanel } from '../async-panel';
import { attachmentAccept } from '../../../shared/media';
import { restoreHistory } from '../diagrams/history-restore';
import NoteCopyDialog from './NoteCopyDialog.vue';
import MoveLocationFields from './MoveLocationFields.vue';
import { referenceIssueMessage, type DirectoryInfo, type OrganizeInput, type OrganizationReply, type ReferenceIssue } from '../../../shared/organization-contracts';
import '../whiteboards/whiteboards.css';
import { createPrimaryDocument, pendingCreation, cancelCreation, type PendingCreation } from '../diagrams/primary-creation';
import { diagramFences, isDiagramKind } from '../../../shared/diagram-fences';
import { findDiagramRange, withDiagramPreview } from '../editor/diagram-edits';
import { hashDiagramCode, stripDiagramPreviews, type DiagramSaveNeed } from '../../../shared/diagram-portability';

import { frontmatterRange } from '../../../shared/frontmatter-range';
import { collectCurrentDiagramSaveNeeds } from '../diagrams/save-policy';
import { createUploadQueue, type UploadItem } from '../editor/upload-queue';
import type { EditorSnapshot } from '../editor/contracts';
import { emptyWhiteboard, whiteboardFence, whiteboardId } from '../../../shared/whiteboard';
import { syncDiagrams, clearDiagrams } from '../whiteboards/diagrams';
import { deferImageSource } from '../image-requests';
import { markdownTasks } from '../../../shared/markdown-tasks';
import { knowledgeMarkdown } from '../../../shared/knowledge-markdown';

import { defineAsyncComponent, reactive, ref, shallowRef, computed, onMounted, onBeforeUnmount, watch, nextTick, useId } from 'vue';
import { useNoteTemplates } from '../useNoteTemplates';
import type { TemplateKey, Period } from '../note-templates';
import type { NoteTask, NoteTaskPage } from '../../../shared/note-tasks';
import { NModal, NAlert } from 'naive-ui';
import { Button as AButton, Input as AInput, Alert as AAlert, Select as ASelect, Popover as APopover, Dropdown as ADropdown, Menu as AMenu, MenuItem as AMenuItem } from 'ant-design-vue';
import ToDooCaptureDialog from './to-doo/ToDooCaptureDialog.vue';
import ToDooListTreeSelect from './to-doo/ToDooListTreeSelect.vue';
import MarkdownIt from 'markdown-it';
import { markdownStyles } from '../../../shared/markdown-styles';
import DOMPurify from 'dompurify';
import type { NoteDocument, TreeEntry } from '../../../shared/contracts';
import { officeFormat, officeLabels, type OfficeDocument } from '../../../shared/office';
import { api, ApiError, resetCsrf } from '../api';
import { copyText } from '../copy-text';
import Icon from './Icon.vue';
import LoadingState from './LoadingState.vue';
import TreeBranch from './TreeBranch.vue';
import { parentPath, useLibraryOrder } from '../library-order';
import { useLibraryDrag } from '../library-drag';
import TreePullRefresh from './TreePullRefresh.vue';
import '../library-drag.css';
import TreeContextMenu, { type TreeAction } from './TreeContextMenu.vue';
import CollectionWorkspace from './CollectionWorkspace.vue';
import NotebookHome from './NotebookHome.vue';
import FolderNavigation from './FolderNavigation.vue';
import SearchMatchText from './SearchMatchText.vue';
import { createCollectionFeed } from '../collection-feed';
import type { CollectionNote } from '../../../shared/collection-contracts';
import NoteEditorHost from './NoteEditorHost.vue';
import ShareDialog from './ShareDialog.vue';
import type { ShareOptions, ShareStatus } from '../../../shared/share-contracts';
import { documentEditorEnabled } from '../editor/compatibility';
import type { EditorKind, ImageReplacementTarget, SelectionBookmark } from '../editor/contracts';
import { handleSaveShortcut } from '../editor/keyboard-shortcuts';
import { captureAssetTarget, resolveAssetTarget, type AssetTarget } from '../editor/asset-bookmark';
import NoteEditorTools from './NoteEditorTools.vue';
import EditorModes from './EditorModes.vue';
import EditorHistoryControls from './EditorHistoryControls.vue';
import DocumentBreadcrumb from './DocumentBreadcrumb.vue';
import DocumentNavigation from './DocumentNavigation.vue';
import { emptyToolbarState } from '../editor/toolbar-state';
import DocumentOutline from './DocumentOutline.vue';
import { outlineFromTokens, type OutlineHeading } from '../document-outline';
import WorkspaceFooter from './WorkspaceFooter.vue';
import WorkspaceHeader from './WorkspaceHeader.vue';
import { compactWorkspaceQuery } from '../workspace-layout';
import { provideWorkspaceMainMenu, createAppNavigationMemory } from '../workspace-main-menu';
import SettingsWorkspace from './settings/SettingsWorkspace.vue';
import SettingsOverlay from './settings/SettingsOverlay.vue';
import {stopSync} from '../studio/sync';
import {confirmOfflineLogout} from '../offline-notes';
import {takeClip} from '../incoming-clip';
import {changeCheck, mismatches} from '../task-checks';
import NoteTabs from './NoteTabs.vue';
import VersionNotice from './VersionNotice.vue';
import MergeNote from './MergeNote.vue';
import AppsWorkspace from './AppsWorkspace.vue';
import ToDooReminderCards from './to-doo/ToDooReminderCards.vue';
import type { ToDooReminderCard } from '../../../shared/to-doo-reminders';
import { toDooReminderSelection } from '../to-doo-reminders';
import {
  provideShortcuts, appCommands, appHome, appLocation, pinnedApps, setAppPinned, setMobileFavorite,
  workspaceApps, type AppLocation, type WorkspaceAppId,
} from '../app-shortcuts';
import { createBlogWorkbench, type BlogSection } from '../blog-workbench';
import { prepareBlogDiagrams } from '../blog-diagrams';
import { toDooCaptureFromNote } from '../to-doo-capture';
import { toDooCommandSchema, type ToDooCommand, type ToDooSnapshot } from '../../../shared/to-doo-contracts';
import { settingsSections, normalizeSettingsSection } from '../settings';
import { editorPreferences, setEditorPreferences } from '../preferences';
import { createEditorViewTransitions } from '../editor/view-transitions';
import type { LibraryTab, SettingsSection } from '../../../shared/settings-contracts';
import GitSyncDrawer from './GitSyncDrawer.vue';
import { gitUnsaved, type WorkspaceChangeDetail } from '../git-sync';
import NoteActions from './NoteActions.vue';
import SidebarResizer from './SidebarResizer.vue';
import DraftRecovery from './DraftRecovery.vue';
import NoteMoveDialog from './NoteMoveDialog.vue';
import DirectoryTreeSelect from './DirectoryTreeSelect.vue';
import SetupImport from './SetupImport.vue';
import { useNoteDraft } from '../useNoteDraft';
import { filenameResults, mergeSearchResults, searchHighlightPattern, type WorkspaceSearchResult } from '../search-results';
import { searchNeedle } from '../../../shared/search-matching';
import { previewSource } from '../preview-source';
import { markdownDestination, markdownAnchorLines } from '../markdown-links';
import { noteDraftBase } from '../drafts';
import { clearMcpSettings } from '../mcp-settings-draft';
import {
  createWorkspaceNavigation,
  readWorkspaceRoute,
  toDooRouteSelection,
  type ToDooRouteSelection as ToDooSelection,
  toDooSections,
  type WorkspaceRoute,
  type WorkspaceNavigationState,
  type ToDooAppSection,
} from '../navigation';
import { refreshFeatures, clearFeatures, features } from '../features';
import { clearGitStatus, gitStatus, refreshGitStatus } from '../git/status';
import type { NoteInfo, FileReply, OutlinePage, FileOperation, SearchOutput, MoveNoteResult } from '../../../shared/knowledge-contracts';
const TransferPanel = asyncPanel(() => import('./settings/TransferPanel.vue'));
const TrashWorkspace = asyncPanel(() => import('./TrashWorkspace.vue'));
const DocumentProperties=defineAsyncComponent(()=>import('./DocumentProperties.vue'));
const QuickCenter=asyncPanel(()=>import('./QuickCenter.vue'));
const AiPanel=asyncPanel(()=>import('./ai/AiPanel.vue'));
const aiOpen=ref(false),aiMounted=ref(false);
const aiLaunch=ref<AiLaunch>();
const LinkedTasks=asyncPanel(()=>import('./LinkedTasks.vue'));
const NavigationTools = asyncPanel(() => import('./NavigationTools.vue'));
const navigationToolsOpen = ref<'more' | 'settings'>();
const quickCenter=ref(false),linkedTasks=ref(false);
type TaskIdea = import('../../../shared/studio-targets').TaskIdea;
type MediaSource = import('../studio/media-source').MediaSource;
const quickDrafts=ref<TaskIdea[]>([]);
const quickInitial=ref<'task'|'schedule'>();
const StructuredNotes=defineAsyncComponent(()=>import('./StructuredNotes.vue'));
const ResourcePublication=defineAsyncComponent(()=>import('./ResourcePublication.vue'));
const publishFolder=ref<string>();
const noteViewsOpen=ref(false);
const SelectionNotes=defineAsyncComponent(()=>import('./SelectionNotes.vue'));
const LiveBlocks=defineAsyncComponent(()=>import('../studio/LiveBlocks.vue'));
const WebCaptureDialog = defineAsyncComponent(() => import('./WebCaptureDialog.vue'));
const NoteBacklinks=defineAsyncComponent(()=>import('./NoteBacklinks.vue'));
const DiagramSaveDialog=defineAsyncComponent(()=>import('./DiagramSaveDialog.vue'));
const diagramSaveContext=ref<{id:string;epoch:number;markdown:string;needs:DiagramSaveNeed[]}>();
const diagramSaveBusy=ref(false),diagramSaveError=ref('');
const backlinksOpen=ref(false);
async function openBacklink(id:string){backlinksOpen.value=false;await run(()=>openNote(id));}
async function finishDiagramSave(generate:boolean){
  const target=diagramSaveContext.value;
  if(!target||diagramSaveBusy.value)return;
  const isCurrent=()=>currentView(target.id,target.epoch)&&draft.value===target.markdown;
  if(!isCurrent()){diagramSaveContext.value=undefined;tell('正文已变化，请重新保存');return;}
  diagramSaveBusy.value=true;diagramSaveError.value='';
  try{
    let markdown=target.markdown;
    if(generate){
      const {prepareDiagramSource}=await import('../diagrams/prepare-source');
      const {persistDiagramPreview}=await import('../diagrams/persist-preview');
      if(target.needs.length>32)throw Error('本次图形较多，请分批生成通用预览，也可以仅保存源码');
      for(const need of [...target.needs].sort((a,b)=>b.from-a.from)){
        const prepared=await prepareDiagramSource({kind:need.kind,code:need.code,noteId:target.id});
        if(!isCurrent())throw Error('正文已变化，已准备的附件保留，请重新确认保存');
        const result=await persistDiagramPreview({noteId:target.id,notePath:note.value?.relativePath,kind:need.kind,source:prepared.source,png:prepared.png});
        if(!isCurrent())throw Error('笔记已变化，请重新确认保存');
        markdown=withDiagramPreview(markdown,need,result.preview.markdownPath,result.source?.markdownPath,{kind:need.kind,codeHash:need.codeHash,sourceHash:result.sourceHash});
      }
      if((await collectCurrentDiagramSaveNeeds(markdown,markdown,target.id)).length)throw Error('白板设计在生成预览时已变化，请重新生成');
      if(!isCurrent())throw Error('正文已变化，请重新确认保存');
      const attachments=await api(`/api/notes/${target.id}/assets`);
      if(!isCurrent())throw Error('正文已变化，请重新确认保存');
      assets.value=attachments;
    }else markdown=stripDiagramPreviews(markdown,target.needs);
    if(!isCurrent()||!editorRef.value?.replaceMarkdown(markdown,target.markdown))throw Error('正文已变化，请重新确认保存');
    diagramSaveContext.value=undefined;
    await save(undefined,markdown);
    if(!dirty.value&&leaveOpen.value&&pendingNavigation)await leave('save');
  }catch(cause){
    if(currentView(target.id,target.epoch))diagramSaveError.value=cause instanceof Error?cause.message:String(cause);
  }finally{diagramSaveBusy.value=false;}
}
const DiagramDocumentWorkspace=defineAsyncComponent(()=>import('./DiagramDocumentWorkspace.vue'));
const diagramRef=ref<InstanceType<typeof DiagramDocumentWorkspace>>();
const embeddedPrimaryId=ref<string>();
const embeddedPrimaryRef=ref<InstanceType<typeof DiagramDocumentWorkspace>>();
const primaryDiagram=computed(()=>note.value?.documentType&&note.value.documentType!=='markdown');
const unfinishedCreation=ref<PendingCreation>();
const boardDirty=ref(false),boardPickerOpen=ref(false),boardCreating=ref(false);
let boardInsertTarget:{id:string;epoch:number;content:string;selection:SelectionBookmark}|undefined;
const propertiesOpen=ref(false),readingExportBusy=ref(false);
let editorDialogSnapshot:{id:string;epoch:number;snapshot:EditorSnapshot}|undefined;
const propertiesSource=ref('');
async function captureEditorDialog() {
  if(!note.value||formatDisabled.value)return false;
  const id=note.value.id,epoch=viewEpoch,snapshot=await editorRef.value?.flush();
  if(!snapshot||!currentView(id,epoch))return false;
  editorDialogSnapshot={id,epoch,snapshot};propertiesSource.value=snapshot.markdown;return true;
}
async function openProperties(){try{if(await captureEditorDialog())propertiesOpen.value=true;}catch(cause){showError(cause);}}
function applyProperties(markdown:string){
  const target=editorDialogSnapshot;
  if(!target||!currentView(target.id,target.epoch)||!editorRef.value?.replaceMarkdown(markdown,target.snapshot.markdown)){
    tell('正文已变化，请重新打开属性后修改');return;
  }
  propertiesOpen.value=false;tell('属性已应用，请手动保存笔记');
}
async function exportReading(print=false){
  if(!note.value||readingExportBusy.value)return;
  const printWindow=print?window.open('','_blank'):null;
  const id=note.value.id,epoch=viewEpoch,title=note.value.title,relativePath=note.value.relativePath;
  readingExportBusy.value=true;
  try{
    const snapshot=await editorRef.value?.flush();
    let markdown=snapshot?.markdown??draft.value;
    if(!currentView(id,epoch)){printWindow?.close();return;}
    const resolverAssets=[...assets.value];
    const stale=await collectCurrentDiagramSaveNeeds(markdown,markdown,id);
    markdown=stripDiagramPreviews(markdown,stale);
    const {buildReadingHtml,downloadReadingHtml,printReadingHtml}=await import('../reading-export');
    const html=await buildReadingHtml({title,markdown,unavailablePreviews:stale.length,resolveImage:async(source)=>{
      const path=localPath(source,relativePath),asset=resolverAssets.find(a=>a.relativePath===path);
      if(!asset||!/^image\//.test(asset.mime||''))return undefined;
      const response=await fetch('/api/assets/'+asset.id,{credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!response.ok)throw Error('附件暂时无法导出，请重试');return response.blob();
    }});
    if(print)await printReadingHtml(html,printWindow);else downloadReadingHtml(html,title);
  }catch(cause){printWindow?.close();showError(cause);}finally{readingExportBusy.value=false;}
}
const LargeFileWorkspace=defineAsyncComponent(()=>import('./LargeFileWorkspace.vue'));
const NoteHistoryDialog=defineAsyncComponent(()=>import('./NoteHistoryDialog.vue'));
const noteHistoryRef = ref<InstanceType<typeof NoteHistoryDialog>>();
const historyWriteLocked = computed(() => !!noteHistoryRef.value?.hasPendingRestore());
const noteInfo = ref<NoteInfo>(),
  largeRef = ref<InstanceType<typeof LargeFileWorkspace>>(),
  largeDirty = ref(false);
const blogModel = createBlogWorkbench(api, prepareBlogDiagrams);
const initialWorkspace = readWorkspaceRoute();
const appsApp = ref<WorkspaceRoute['app']>(initialWorkspace.app);
const appsLocation = ref<AppLocation>(appLocation(initialWorkspace));
const assistantLaunch = shallowRef<AiLaunch>();
const mediaSource=ref<MediaSource>();
const mediaOrigin=shallowRef<WorkspaceRoute>();
const settingsOrigin=shallowRef<WorkspaceRoute>();
const conflictId=ref<string>();
const settingsRef = ref<InstanceType<typeof SettingsWorkspace>>();
const libraryTab = ref<LibraryTab>(initialWorkspace.libraryTab || 'files');
let confirmedSettingsLeave = -1;
function allowSettingsLeave(intent: number) {
  if (panel.value !== 'settings' || confirmedSettingsLeave === intent) return true;
  if (settingsRef.value?.requestLeave() === false) return false;
  confirmedSettingsLeave = intent;
  return true;
}
const Notifications = asyncPanel(() => import('../studio/Notifications.vue'));
const noticesOpen = ref(false);
function openNotifications() {
  drawer.value = false;
  noticesOpen.value = true;
}
function noticeAction(key: string, id?: string) {
  noticesOpen.value = false;
  if (key === 'status') void openConflict(id);
  else void openReminderTarget();
}
function openOfficePage(id: string, page?: number) {
  return run(async () => {
    await openOfficeById(id);
    if (activeOffice.value?.id === id) officeCitation.value = { id, page: page || 1 };
  });
}
const settingsReturnLabel=computed(()=>settingsOrigin.value?
  '返回'+(workspaceApps.find(item=>item.id===settingsOrigin.value?.app)?.name || '笔记'):'返回笔记');
const appOriginLabel=computed(()=>{
 const tool=appsLocation.value.tool;
 if(tool==='sync')return '返回设置';
 if(mediaSource.value && mediaOrigin.value?.section==='library')return '返回文件检查';
 if(tool==='offline'||tool==='cross'||tool==='inbox'||tool==='ocr'||mediaSource.value)return '返回笔记';
 return '';
});

const appsSection = ref<BlogSection | ToDooAppSection>(
  initialWorkspace.appSection || (appsApp.value === 'to-doo' ? 'tasks' : 'overview'),
);
const toDooSelection = ref<ToDooSelection>(toDooRouteSelection(initialWorkspace));
const appsRef = ref<InstanceType<typeof AppsWorkspace>>();
const appTitle = computed(() =>
  workspaceApps.find(item => item.id === appsApp.value)?.name ??
  (appsLocation.value.tool === 'sync' ? '设置' : appsLocation.value.tool ? '笔记' : 'DooKnow'));
const OfficeFileView = defineAsyncComponent(() => import('./OfficeFileView.vue'));
const ReferencePane=defineAsyncComponent(()=>import('./ReferencePane.vue'));
const referenceMounted=ref(false),referenceOpen=ref(false);
function openReference(){
 if(formatDisabled.value)return;
 aiOpen.value=false;drawer.value=false;
 referenceMounted.value=true;
 referenceOpen.value=true;
}
async function insertReference(source:{path:string;line:number;text:string;pdf:boolean}){
 const editor=editorRef.value,doc=note.value;
 if(!editor||!doc||formatDisabled.value||panel.value!=='note')return;
 const state=await editor.flush();
 if(editor!==editorRef.value||doc.id!==note.value?.id||state.noteId!==doc.id||formatDisabled.value)return;
 const from=doc.relativePath.split('/').slice(0,-1), to=source.path.split('/');
 while(from.length&&from[0]===to[0]){from.shift();to.shift();}
 const url='../'.repeat(from.length)+to.map(part=>encodeURIComponent(part).replaceAll('(','%28').replaceAll(')','%29')).join('/');
 const place=(source.pdf?'#page=':'#L')+source.line;
 const caption=to.at(-1)?.replace(/[\\[\]]/g,'')||'参考资料';
 const text=source.text.split(/\r?\n/).map(line=>'> '+line.replace(/([\\`*_~[\]<>])/g,'\\$1')).join('\n')+
   '\n\n来源 · ['+caption+' · 第 '+source.line+(source.pdf?' 页':' 行')+']('+url+place+')';
 const at=editor.selection();
 if(!editor.insertSourceSnippet(text,state.markdown,{...at,head:at.anchor})){tell('编辑位置已改变，请重新核对再插入。');return;}
 if(window.innerWidth<900)referenceOpen.value=false;
 tell('已插入包含来源的摘录，可撤销。');
}
const officeCitation=ref<{id:string;page:number}>();
const officeView = ref<InstanceType<typeof OfficeFileView>>();
const activeOffice = ref<OfficeDocument>();
const selectionNotes = ref<InstanceType<typeof SelectionNotes>>();
const annotationsDirty = computed(()=>!!selectionNotes.value?.hasUnsavedChanges?.());
function allowAnnotationLeave(){
  return !annotationsDirty.value || selectionNotes.value?.requestLeave?.() !== false;
}
const officeDirty = computed(() => !!officeView.value?.hasUnsavedChanges());
let confirmedOfficeLeave = -1;
function allowOfficeLeave(intent: number) {
  if (panel.value !== 'office' || !officeDirty.value || confirmedOfficeLeave === intent) return true;
  if (!officeView.value?.requestLeave()) return false;
  confirmedOfficeLeave = intent;
  return true;
}
const workspaceMenuHost = provideWorkspaceMainMenu();
const activeAppMenu = computed(() => panel.value === 'apps' ? workspaceMenuHost.current.value : undefined);
const appOwnsNavigation = computed(() => activeAppMenu.value?.navigationMode === 'embedded');
const appNavigationMemory = createAppNavigationMemory();
appNavigationMemory.remember(initialWorkspace);
let confirmedAppLeaveIntent = -1;
let appReturnRoute: WorkspaceRoute | undefined;
let sourceApp: {target: WorkspaceAppId; route: WorkspaceRoute} | undefined;
function rememberAppReturnRoute() {
  const route = navigation.currentRoute();
  if (panel.value !== 'apps' && route.view !== 'apps' && !(panel.value==='settings'&&settingsOrigin.value)) appReturnRoute = { ...route };
}
async function confirmAppLeave(intent: number): Promise<boolean> {
  if (confirmedAppLeaveIntent === intent || panel.value !== 'apps') return currentIntent(intent);
  if ((await appsRef.value?.requestLeave()) === false || !currentIntent(intent)) return false;
  confirmedAppLeaveIntent = intent;
  return true;
}
async function returnFromApp() {
  const intent = ++navigationIntent;
  drawer.value = false;
  await run(async () => {
    if (!await confirmAppLeave(intent)) return;
    appNavigationMemory.remember(navigation.currentRoute());
    if(appsLocation.value.tool==='sync') {
      await backFromSettings(intent,{view:'settings',section:'git'});return;
    }
    if(!mediaSource.value && ['inbox','offline','cross','ocr'].includes(appsLocation.value.tool||'')){
      await backFromSettings(intent,returnRoute);return;
    }
    if(mediaSource.value&&mediaOrigin.value){
      await backFromSettings(intent,mediaOrigin.value);return;
    }
    const source = sourceApp && sourceApp.target === appsApp.value ? sourceApp.route : undefined;
    sourceApp = undefined;
    await backFromSettings(intent, source || appReturnRoute || returnRoute);
  });
}

type CaptureCommand = Extract<ToDooCommand, { action: 'create_task' }>;
type CapturedTask = CaptureCommand['payload'];
type PendingCapture = { datasetId: string; command: CaptureCommand };
const toDooCaptureOpen = ref(false), toDooCaptureBusy = ref(false), toDooCaptureError = ref('');
const toDooCaptureFormId = 'to-doo-capture-' + useId();
const capturedTask = ref<CapturedTask>(), capturedList = ref('inbox');
const captureLists = ref<ToDooSnapshot['lists']>([]);
const captureDataset = ref(''), capturePending = ref<PendingCapture>();
const captureRecovery = new Map<string, PendingCapture>();
let captureKey = '', captureEpoch = 0;
function noteCaptureKey(scope: { ownerId: string; knowledgeId: string }, noteId: string) {
  return 'dooknow.to-doo.note-capture:' + JSON.stringify([scope.ownerId, scope.knowledgeId, noteId]);
}
function readPendingCapture(key: string, noteId: string) {
  if (captureRecovery.has(key)) return captureRecovery.get(key);
  try {
    const value = JSON.parse(sessionStorage.getItem(key) || 'null') as PendingCapture | null;
    const parsed = toDooCommandSchema.safeParse(value?.command);
    if (value && typeof value.datasetId === 'string' && parsed.success &&
        parsed.data.action === 'create_task' && parsed.data.payload.source?.noteId === noteId)
      return value; // Replay the original body, including the original presence of optional fields.
  } catch { /* The in-memory draft is still available when browser storage is disabled. */ }
}
function retainPendingCapture(key: string, value?: PendingCapture) {
  if (value) captureRecovery.set(key, value);
  else captureRecovery.delete(key);
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch { /* Retain in this workspace instance when storage is unavailable. */ }
}
async function captureNoteTask(check?:{from:number;to:number;text:string}) {
  linkedTasks.value=false;
  const target = note.value, scope = draftScope.value;
  if (!target || !scope || toDooCaptureBusy.value) return;
  const epoch = ++captureEpoch;
  const key = noteCaptureKey(scope, target.id);
  const current = () => epoch === captureEpoch && note.value?.id === target.id && currentCreationScope(scope);
  try {
    await editorRef.value?.flush();
    if (!current()) return;
    const markdown = noteInfo.value?.editorMode === 'full' ? draft.value : '';
    if(check && markdown.slice(check.from,check.to).trim()!==check.text){
      tell('笔记已变化，请重新选择待办事项');
      return;
    }
    const pending = readPendingCapture(key, target.id);
    captureKey = key;
    capturePending.value = pending;
    capturedTask.value = pending ? JSON.parse(JSON.stringify(pending.command.payload)) : toDooCaptureFromNote({ noteId: target.id, title: target.title || target.relativePath,
      markdown, savedMarkdown: noteInfo.value?.editorMode === 'full' ? savedContent.value : '',
      selection: check ? {anchor:check.from,head:check.to} : mode.value === 'preview' ? undefined : editorRef.value?.selection(), contentHash: noteInfo.value?.contentHash });
    capturedList.value = pending?.command.payload.listId ?? 'inbox';
    captureLists.value = [];
    captureDataset.value = '';
    toDooCaptureError.value = '';
    toDooCaptureOpen.value = true;
    let cursor: string | undefined;
    do {
      const query = new URLSearchParams({ kind: 'list', limit: '500' });
      if (cursor) query.set('cursor', cursor);
      const response = await api<ToDooSnapshot>('/api/to-doo/state?' + query);
      if (!current() || !toDooCaptureOpen.value) return;
      if ((pending && response.datasetId !== pending.datasetId) ||
          (captureDataset.value && response.datasetId !== captureDataset.value)) {
        captureDataset.value = '';
        throw Error('To Doo 数据集已变化，请回到原资料库核对这次提交。');
      }
      captureDataset.value = response.datasetId;
      captureLists.value.push(...response.lists.filter(list => !list.deletedAt && !list.archivedAt));
      cursor = response.page.nextCursor || undefined;
    } while (cursor);
  } catch (cause) {
    if (current()) toDooCaptureError.value = cause instanceof Error ? cause.message : '暂时无法准备任务';
  }
}
async function saveCapturedTask() {
  const task = capturedTask.value, scope = draftScope.value;
  if (!task || !scope || !captureDataset.value || toDooCaptureBusy.value) return;
  const noteId = task.source?.noteId;
  if (!noteId || note.value?.id !== noteId || noteCaptureKey(scope, noteId) !== captureKey) {
    toDooCaptureOpen.value = false;
    tell('原资料已切换，请从当前笔记重新打开任务表单。');
    return;
  }
  const retry = capturePending.value, key = captureKey, epoch = captureEpoch;
  const pending = retry ?? {
    datasetId: captureDataset.value,
    command: JSON.parse(JSON.stringify({ requestId: crypto.randomUUID(), action: 'create_task',
      payload: { ...task, listId: capturedList.value === 'inbox' ? null : capturedList.value } })) as CaptureCommand,
  };
  const current = () => epoch === captureEpoch && currentCreationScope(scope) &&
    note.value?.id === pending.command.payload.source?.noteId;
  toDooCaptureBusy.value = true; toDooCaptureError.value = '';
  capturePending.value = pending;
  retainPendingCapture(key, pending);
  try {
    if (retry) {
      const state = await api<ToDooSnapshot>('/api/to-doo/state?kind=list&limit=1');
      if (!current()) return;
      if (state.datasetId !== pending.datasetId) throw Error('To Doo 数据集已变化，请回到原资料库核对这次提交。');
    }
    const result = await api<{ ids: string[] }>('/api/to-doo/commands', 'POST', pending.command);
    if (!result.ids?.[0]) throw Error('任务结果待核对，请重试原提交。');
    retainPendingCapture(key);
    if (!current()) return;
    capturePending.value = undefined;
    toDooCaptureOpen.value = false;
    const list = pending.command.payload.listId;
    appsLocation.value = {};
    appsApp.value = 'to-doo'; appsSection.value = 'tasks'; toDooSelection.value = { task: result.ids[0], ...(list ? { list } : {}) };
    await openApps();
  } catch (cause) {
    const rejected = cause instanceof ApiError && cause.status >= 400 && cause.status < 500 &&
      ![408, 425, 429].includes(cause.status) && !cause.data.retryable &&
      (!retry || [400, 404, 422].includes(cause.status));
    if (rejected) retainPendingCapture(key);
    if (current()) {
      if (rejected) capturePending.value = undefined;
      toDooCaptureError.value = cause instanceof Error ? cause.message : '任务结果待核对，请重试原提交。';
    }
  }
  finally { toDooCaptureBusy.value = false; }
}
async function openBlogNote(id: string, line?: number) {
  await run(async () => {
    if (note.value?.id === id) {
      const route = { note: id, ...(line ? { line } : {}) };
      await applyRoute(route);
      if (panel.value === 'note') navigation.commit(route);
    } else await openNote(id, line);
  });
}
async function resolveAppSection(app: WorkspaceRoute['app'], section?: BlogSection | ToDooAppSection, selection: ToDooSelection = {}): Promise<BlogSection | ToDooAppSection> {
  if (section) return section;
  if (app !== 'to-doo') return 'overview';
  if (selection.habit) return 'habits';
  if (selection.anniversary) return 'anniversaries';
  if ((['task', 'occurrence', 'list', 'date', 'calendarView', 'taskFilter'] as const).some(key => selection[key] !== undefined)) return 'tasks';
  try {
    const preferences = await api<{ defaultView: string }>('/api/to-doo/settings');
    if (toDooSections.includes(preferences.defaultView as ToDooAppSection)) return preferences.defaultView as ToDooAppSection;
  } catch { /* Keep the app accessible if its preferences cannot be read. */ }
  return 'tasks';
}
function navigateApp(app: WorkspaceRoute['app'], section?: BlogSection | ToDooAppSection, selection: ToDooSelection = {}) {
  return goApp({ app, appSection:section, ...(app === 'to-doo' ? selection : {}) });
}
function sameTaskWorkspace(next: WorkspaceRoute) {
  return panel.value === 'apps' && appsApp.value === 'to-doo' && !appsLocation.value.tool &&
    next.app === 'to-doo' && !next.tool;
}
async function goApp(destination: WorkspaceRoute, launch?:AiLaunch) {
  if (historyWriteLocked.value) return;
  const intent = ++navigationIntent;
  await run(async () => {
    const {app} = destination;
    const location = appLocation(destination);
    const section = location.tool ? 'overview' : await resolveAppSection(app, destination.appSection, destination);
    if (!currentIntent(intent)) return;
    if (sameTaskWorkspace(destination)) {
      if (await appsRef.value?.requestSectionLeave(section as ToDooAppSection) === false) return;
    } else if (await retainNoteContext(intent) === false) return;
    if (!currentIntent(intent)) return;
    rememberAppReturnRoute();
    const from = navigation.currentRoute();
    appNavigationMemory.remember(from);
    if (app !== from.app || from.tool !== location.tool) {
      sourceApp = app && app !== from.app && from.view==='apps' && (from.app || from.tool) && !location.tool
        ? {target:app, route:from} : undefined;
    }
    const selection: ToDooSelection = app === 'to-doo' ? toDooRouteSelection(destination) : {};
    if (app === 'to-doo' && !destination.appSection && section === 'tasks' &&
        !Object.values(selection).some(value => value !== undefined)) selection.taskFilter = 'today';
    const route: WorkspaceRoute = {view:'apps', app, ...location, ...selection};
    if (!location.tool && (app === 'to-doo' || app === 'blog' || app === 'graph')) route.appSection = section;
    if (app === 'assistant') assistantLaunch.value = launch;
    appsApp.value = app;
    appsLocation.value = location;
    appsSection.value = section;
    toDooSelection.value = selection;
    panel.value = 'apps';
    drawer.value = false;
    navigation.commit(route);
    appNavigationMemory.remember(route);
  });
}
// Child selection events have already passed that editor's leave check.
// Keep the mounted editor when only the selected project, site or article changes.
function locateInApp(next: AppLocation, replace = false) {
  if (panel.value !== 'apps') return;
  const app = appsApp.value;
  const location = appLocation({ app, ...next, tool:appsLocation.value.tool });
  const route: WorkspaceRoute = { view:'apps', app, ...location };
  appsLocation.value = location;
  navigation.commit(route, replace);
  appNavigationMemory.remember(route);
}
const initialNoteId = new URLSearchParams(window.location.search).get('note');
const noteLine = ref<number | undefined>();
const editorRef = ref<InstanceType<typeof NoteEditorHost>>();
const editorTools = ref<InstanceType<typeof NoteEditorTools>>();
const documentEditingEnabled=documentEditorEnabled();
const editorKind=ref<EditorKind>(documentEditingEnabled?editorPreferences.editorKind:'source');
const editorComposing=ref(false),editorHint=ref('');
watch(()=>editorPreferences.editorKind,value=>{editorKind.value=documentEditingEnabled?value:'source'});
const editorViews = createEditorViewTransitions({
  current: () => ({ kind: editorKind.value, mode: mode.value }),
  context: () => `${note.value?.id}:${viewEpoch}`,
  flush: () => editorRef.value?.flush() ?? Promise.resolve(undefined),
  apply(change) {
    if (!allowAnnotationLeave()) return;
    if ('kind' in change) {
      editorKind.value = change.kind;
      mode.value = 'edit';
      editorHint.value = '';
    } else mode.value = change.mode;
  },
  afterRender: () => nextTick(),
  focus: (bookmark) => editorRef.value?.focus(bookmark),
  cancelPendingFocus: () => editorRef.value?.cancelPendingFocus(),
  error: showError,
});
function switchEditing(kind: EditorKind, sourceOffset?: number) {
  return editorViews.select({ kind, sourceOffset });
}
function changeNoteView(view: 'edit' | 'preview' | 'split') {
  return editorViews.select({ mode: view });
}
const previewRef = ref<HTMLElement>();
const mainRef = ref<HTMLElement>();
const noteOpening = ref(false),
  editorGeneration = ref(0),
  editorTransfer = ref(false);
const moveTarget = ref<Pick<NoteDocument, 'id' | 'relativePath' | 'modifiedAt'>>();
let movingNoteFromList = false;
const copyTarget=ref<TreeEntry>(),copyOpen=ref(false);
let copyIntent=0;
async function copied(result:{id:string;relativePath:string}){
  const intent=copyIntent;
  await run(async()=>{await refresh();if(currentIntent(intent))await openNote(result.id);tell('已创建文档副本');});
}
const moveOpen = ref(false),
  importOpen = ref(false),
  quickBusy = ref(false);
const parsedLine = Number(window.location.hash.match(/^#L([1-9]\d*)$/)?.[1]);
const initialLine =
  Number.isSafeInteger(parsedLine) && parsedLine <= 20 * 1024 * 1024 ? parsedLine : undefined;
const props = withDefaults(defineProps<{ username?: string; serviceUnavailable?: string }>(), {
  username: '当前账户',
  serviceUnavailable: '',
});
const emit = defineEmits<{ logout: []; 'retry-service': [] }>();
function returnGitSave() {
  gitSyncOverlay.value?.close();
  if (gitSyncOpen.value) return;
  openNotes();
}
const gitSyncOpen = ref(false);
const gitSyncOverlay = ref<InstanceType<typeof GitSyncDrawer>>();
const gitAvailable = computed(() => features.value.git?.state === 'enabled');
const gitChangeCount = computed(() =>
  gitStatus.value?.repository === 'ready' && !gitStatus.value.code
    ? gitStatus.value.changes?.length
    : undefined,
);
watch(gitAvailable, (enabled) => {
  if (enabled) void refreshGitStatus().catch(() => {});
  else {
    gitSyncOpen.value = false;
    clearGitStatus();
  }
});
const createMenuOpen = ref(false);
const webCaptureOpen = ref(false);
const incomingClip=ref<NonNullable<ReturnType<typeof takeClip>> & {fromQuotes?:boolean}>();
let webCaptureIntent = 0;
let returnRoute: WorkspaceRoute = {};
function openImport() {
  createMenuOpen.value = false;
  importMode.value = 'single';
  importFolder.value =
    folder.value || note.value?.relativePath.split('/').slice(0, -1).join('/') || '00-Inbox';
  importOpen.value = true;
}
const libraryFilesInput = ref<HTMLInputElement>();
const libraryFolderInput = ref<HTMLInputElement>();
const uploadMenuOpen = ref(false);
const libraryUpload = ref<{ folder: string; total: number; processed: number }>();
const libraryFileAction = ref<{ kind: 'move' | 'delete'; entry: TreeEntry; folder: string; name: string }>();
const libraryFileBusy = ref(false), libraryFileError = ref('');
const libraryReferenceHref = ref('');
const libraryReferencesReady = ref(false);
const updateLibraryReferences = ref(true);
let libraryMoveRequestId = '';
let pendingFolderMove: OrganizeInput | undefined;
watch(
  [() => libraryFileAction.value?.folder, () => libraryFileAction.value?.name, updateLibraryReferences],
  () => {
    libraryMoveRequestId = crypto.randomUUID();
    pendingFolderMove = undefined;
    libraryFileError.value = '';
  },
);
let uploadDestination: { folder: string; intent: number; scope: NonNullable<typeof draftScope.value> } | undefined;

function pickLibraryFiles(kind: 'files' | 'folder', target?: string) {
  if (!treeLoaded.value || libraryUpload.value || !draftScope.value) return;
  createMenuOpen.value = false;
  uploadMenuOpen.value = false;
  uploadDestination = {
    folder: target ?? (folder.value || (inboxAvailable.value ? '00-Inbox' : '')),
    scope: draftScope.value, intent: navigationIntent,
  };
  (kind === 'files' ? libraryFilesInput.value : libraryFolderInput.value)?.click();
}

async function uploadLibraryFiles(event: Event) {
  const input = event.target as HTMLInputElement;
  const files = Array.from(input.files || []);
  input.value = '';
  const destination = uploadDestination;
  uploadDestination = undefined;
  if (!files.length || libraryUpload.value || !destination || !currentCreationScope(destination.scope)) return;
  const target = destination.folder;
  libraryUpload.value = { folder: target, total: files.length, processed: 0 };
  error.value = '';
  const failures: string[] = [];
  let uploaded = 0;
  try {
    for (const file of files) {
      if (!alive || !currentCreationScope(destination.scope)) return;
      const path = file.webkitRelativePath || file.name;
      const query = new URLSearchParams({ folder: target, path });
      const body = new FormData();
      body.append('file', file);
      try {
        await api('/api/library-files?' + query, 'POST', body, { timeoutMs: 180_000 });
        uploaded++;
      } catch (cause) {
        failures.push(`${path}：${cause instanceof Error ? cause.message : String(cause)}`);
        if (cause instanceof ApiError && [401, 403, 503].includes(cause.status)) break;
      } finally {
        libraryUpload.value.processed++;
      }
    }
    if (!alive || !currentCreationScope(destination.scope)) return;
    if (uploaded) tell(`已上传 ${uploaded} 个文件`);
    if (failures.length) {
      const remaining = files.length - libraryUpload.value.processed;
      error.value = [
        `${failures.length} 个文件上传失败`,
        ...(remaining ? [`${remaining} 个文件未尝试`] : []),
        ...failures.slice(0, 3),
      ].join('；');
    }
    await refresh();
    if (uploaded === 1 && files.length === 1 && !input.hasAttribute('webkitdirectory') && officeFormat(files[0].name) &&
        currentCreationScope(destination.scope) && currentIntent(destination.intent)) {
      const path = [target, files[0].name].filter(Boolean).join('/');
      const entry = flat.value.find((item) => item.path === path);
      if (entry?.type === 'office') {
        createOpen.value = false;
        query.value = '';
        await openOffice(entry);
      }
    }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    error.value = [error.value, '目录刷新失败：' + message].filter(Boolean).join('；');
  } finally {
    libraryUpload.value = undefined;
  }
}

function libraryFileUrl(path: string) {
  return '/api/library-files/download?' + new URLSearchParams({ path });
}

function downloadLibraryFile(path: string) {
  const link = document.createElement('a');
  link.href = libraryFileUrl(path);
  link.download = '';
  link.click();
}

function openLibraryEntry(entry: TreeEntry) {
  downloadLibraryFile(entry.path);
}
async function applyLibraryFileAction() {
  const target = libraryFileAction.value;
  if (!target || libraryFileBusy.value || (target.kind === 'move' && !libraryReferencesReady.value)) return;
  libraryFileBusy.value = true;
  libraryFileError.value = '';
  const moving = target.kind === 'move';
  const movingFolder = moving && target.entry.type === 'folder';
  try {
    const { completeOrganizationOperation, withOperationPreviews } = await import('../diagrams/operation-previews');
    if (movingFolder) {
      const from = target.entry.path;
      if (!pendingFolderMove) {
        const context = await api<{
          libraryId: string; structureRevision: string; source: DirectoryInfo; toDirectoryId: string | null;
        }>('/api/organization/directory-move-context?' + new URLSearchParams({ path: from, parent: target.folder }));
        pendingFolderMove = {
          requestId: libraryMoveRequestId, libraryId: context.libraryId,
          expectedStructureRevision: context.structureRevision,
          actions: [{
            type: 'move_directory', directoryId: context.source.id, toDirectoryId: context.toDirectoryId,
            name: target.name, expectedSubtreeRevision: context.source.subtreeRevision,
            updateReferences: updateLibraryReferences.value,
          }],
        };
      }
      const receipt = await api<OrganizationReply>('/api/organization/operations', 'POST', pendingFolderMove);
      const operation = await completeOrganizationOperation(receipt.operation.operationId);
      const to = operation.result?.changes.find((change) => change.type === 'move_directory' && change.from === from)?.to;
      if (!to) throw Error('无法核对文件夹的新位置');
      const map = (path: string) => path === from || path.startsWith(from + '/') ? to + path.slice(from.length) : path;
      expandedFolders.value = new Set([...expandedFolders.value].map(map));
      recordRelocation(from, to);
      libraryFileAction.value = undefined;
      tell('文件夹已整理');
      await run(async () => {
        await refresh();
        const next = map(folder.value);
        if (panel.value === 'folder' && next !== folder.value)
          await select({ type: 'folder', path: next, name: next.split('/').at(-1)! });
        else if (panel.value === 'note' && note.value && !dirty.value && map(note.value.relativePath) !== note.value.relativePath)
          await openNote(note.value.id);
        else if (panel.value === 'office' && activeOffice.value?.relativePath) {
          const path = map(activeOffice.value.relativePath);
          if (path !== activeOffice.value.relativePath) {
            const office = flat.value.find((item) => item.type === 'office' && item.path === path);
            if (office?.type === 'office') await openOffice(office);
          }
        }
      });
      return;
    }
    const payload = {
      path: target.entry.path,
      ...(moving ? { folder: target.folder, name: target.name, updateReferences: updateLibraryReferences.value, requestId: libraryMoveRequestId } : {}),
    };
    const result = await withOperationPreviews(() =>
      api<{ path?: string }>('/api/library-files/' + (moving ? 'move' : 'trash'), 'POST', payload, { timeoutMs: 60000 }),
    );
    if (moving && result.path) recordRelocation(target.entry.path, result.path);
    libraryFileAction.value = undefined;
    tell(moving ? '文件已整理' : '文件已移入回收站');
    await run(async () => {
      await refresh();
      if (panel.value !== 'office' || activeOffice.value?.id !== target.entry.id) return;
      const office = result.path && flat.value.find((item) => item.type === 'office' && item.path === result.path);
      if (office && office.type === 'office') await openOffice(office);
      else closeOffice();
    });
  } catch (cause) {
    libraryFileError.value = cause instanceof Error ? cause.message : String(cause);
    libraryReferenceHref.value = '';
    if (cause instanceof ApiError && cause.data.code === 'UNSUPPORTED_REFERENCE') {
      const issue = cause.data.reference as ReferenceIssue | undefined;
      libraryFileError.value = referenceIssueMessage(issue);
      const source = issue && flat.value.find((item) => item.type === 'note' && item.path === issue.sourcePath);
      if (source?.id)
        libraryReferenceHref.value = '/?note=' + encodeURIComponent(source.id) + (issue?.line ? '#L' + issue.line : '');
      // A failed job is terminal. A retry after correcting the note needs a new
      // subtree revision and request ID, even if the destination is unchanged.
      pendingFolderMove = undefined;
      libraryMoveRequestId = crypto.randomUUID();
      return;
    }
    const messages: Record<string, string> = {
      WORKSPACE_BUSY: '知识库正在处理其他操作，请稍后重试。',
      NAME_CONFLICT: '目标目录已有同名项目，请换一个名称。',
      DIRECTORY_CYCLE: '文件夹不能移动到它的子目录中。',
      SAME_PATH: '名称和位置没有变化。',
      SUBTREE_VERSION_CONFLICT: '文件夹内容刚刚变化，请重新打开窗口再试。',
      STRUCTURE_VERSION_CONFLICT: '目录结构刚刚变化，请重新打开窗口再试。',
    };
    libraryFileError.value = messages[libraryFileError.value] || libraryFileError.value;
  } finally {
    libraryFileBusy.value = false;
  }
}
async function openOffice(doc: OfficeDocument, syncUrl = true, intent = ++navigationIntent) {
  if (panel.value === 'office' && activeOffice.value?.id === doc.id) return;
  await guard(async () => {
    await localDrafts.flush();
    if (!currentIntent(intent)) return;
    viewEpoch++;
    noteOpening.value = false;
    note.value = undefined;
    noteInfo.value = undefined;
    draft.value = savedContent.value = '';
    largeDirty.value = boardDirty.value = false;
    activeOffice.value = doc;
    folder.value = doc.relativePath?.split('/').slice(0, -1).join('/') ?? '';
    selected.value = flat.value.find(entry => entry.type === 'office' && entry.id === doc.id)?.path ?? doc.relativePath ?? '';
    collection.value = 'notes';
    panel.value = 'office';
    drawer.value = false;
    if (syncUrl) navigation.commit({ file: doc.id });
  }, intent);
}
async function openOfficeById(id: string, syncUrl = true, intent = ++navigationIntent) {
  if (!treeLoaded.value) await refresh();
  if (!currentIntent(intent)) return;
  const entry = flat.value.find(item => item.type === 'office' && item.id === id);
  if (entry?.type !== 'office') throw new Error('文件已移动或不存在，请刷新目录');
  await openOffice(entry, syncUrl, intent);
}
function closeOffice() {
  if (folder.value) void select({ type: 'folder', path: folder.value, name: folder.value });
  else void browseRoot();
}
function openWebCapture() {
  createMenuOpen.value = false;
  webCaptureIntent = navigationIntent;
  webCaptureOpen.value = true;
}
function storedSidebarWidth() {
  try {
    const width = Number(localStorage.getItem('dooknow.sidebarWidth'));
    if (Number.isFinite(width) && width >= 240 && width <= 400) return width;
  } catch {}
  return 240;
}
const sidebarCollapsed = ref(false);
const editorState = ref(emptyToolbarState());
const navigationState = ref<WorkspaceNavigationState>({ canBack: false, canForward: false });
const sidebarWidth = ref(storedSidebarWidth()),
  showLineNumbers = ref(editorPreferences.lineNumbers);
function saveSidebarWidth() {
  try {
    localStorage.setItem('dooknow.sidebarWidth', String(sidebarWidth.value));
  } catch {}
}
const tree = ref<TreeEntry[]>([]),
  treeLoaded = ref(false),
  treeRefreshing = ref(true),
  note = ref<NoteDocument>(),
  folder = ref(''),
  selected = ref(''),
  draft = ref(''),
  savedContent = ref(''),
  mode = ref<'edit' | 'preview' | 'split'>(editorPreferences.mode),
  drawer = ref(false),
  busy = ref(false),
  error = ref(''),
  notice = ref('');
const treeMenu = ref<InstanceType<typeof TreeContextMenu>>();
const staleHistoryBase = ref<{ noteId: string; modifiedAt: string }>();
const treeMenuPath = ref('');
let treeRefreshEpoch = 0;
let treeTag = '';
let treeRefreshRequest: Promise<void> | undefined;
const collection = ref<'notes' | 'recent' | 'favorites'>('notes');
const collectionFeed = createCollectionFeed(api);
const favoriteBusy = ref(false);
const favoriteIds = computed(() => {
  const values = new Map(flat.value.filter(entry => entry.id).map(entry => [entry.id!, !!entry.favorite]));
  for (const [id, value] of collectionFeed.favoriteStates.value) values.set(id, value);
  return [...values].filter(([, favorite]) => favorite).map(([id]) => id);
});
const currentFavorite = computed(() => !!note.value && favoriteIds.value.includes(note.value.id));
async function toggleFavorite(id: string, next = !favoriteIds.value.includes(id)) {
  if (favoriteBusy.value) return;
  favoriteBusy.value = true;
  try {
    const result = await api<{ favorite: boolean }>(`/api/notes/${id}/favorite`, 'PUT', {
      favorite: next,
    });
    // A tree read started before this mutation must not restore its old favorite state.
    treeRefreshEpoch++;
    const entry = flat.value.find((item) => item.id === id);
    if (entry) entry.favorite = result.favorite;
    collectionFeed.updateFavorite(id, result.favorite);
    tell(result.favorite ? '已收藏' : '已取消收藏');
  } finally {
    favoriteBusy.value = false;
  }
}
async function showCollection(view: 'recent' | 'favorites', syncUrl = true, intent = ++navigationIntent) {
  await run(async () => {
    if (await retainNoteContext(intent) === false) return;
    if (!currentIntent(intent)) return;
    collection.value = view;
    panel.value = 'collection';
    query.value = '';
    sidebarCollapsed.value = false;
    drawer.value = false;
    if (syncUrl) navigation.commit({ view });
    await collectionFeed.select(view);
    await collectionFeed.checkForUpdates(view);
    if (collectionFeed.updated.value && collectionFeed.scrollTop.value < 80) await collectionFeed.refresh();
  });
}
async function favoriteCard(item: CollectionNote) { await run(() => toggleFavorite(item.id, !item.favorite)); }
async function createFromCollection() { if (!treeLoaded.value) await run(refresh); create('note'); }
function showTreeMenu(entry: TreeEntry, event: MouseEvent | KeyboardEvent) {
  treeMenu.value?.open(entry, event);
}
function folderRowKey(entry: TreeEntry, event: KeyboardEvent) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    event.stopPropagation();
    showTreeMenu(entry, event);
  }
}
async function treeAction(entry: TreeEntry, action: TreeAction, destination?: string) {
  await run(async () => {
    if (action === 'favorite' && entry.id) {
      await toggleFavorite(entry.id);
    } else if (action === 'copy') {
      await copyText(entry.path);
      tell('路径已复制');
    } else if(action==='duplicate'&&entry.id){
      copyTarget.value=entry;copyIntent=navigationIntent;copyOpen.value=true;
    } else if (action === 'new-note' || action === 'new-folder' || action === 'new-whiteboard' || action === 'new-mindmap' || action === 'new-flowchart') {
      create(action === 'new-whiteboard'?'whiteboard':action === 'new-mindmap'?'mindmap':action === 'new-flowchart'?'flowchart':action === 'new-note' ? 'note' : 'folder', entry.path);
    } else if(action==='media'&&entry.type==='file'){
      await recognizeMedia({path:entry.path,name:entry.name});
    } else if (action === 'publish') {
      publishFolder.value=entry.path;
    } else if (action === 'upload-files' || action === 'upload-folder') {
      pickLibraryFiles(action === 'upload-files' ? 'files' : 'folder', entry.path);
    } else if (action === 'open') {
      if (entry.type !== 'note' || note.value?.id !== entry.id) await select(entry);
      else {
        await retainNoteContext();
        panel.value = 'note';
        selected.value = entry.path;
        drawer.value = false;
        navigation.commit({ note: entry.id, line: noteLine.value });
      }
    } else if (action === 'download-complete' && !downloading.value) {
      downloading.value = true;
      try {
        const delivery = await import('../diagrams/portable-download');
        if (entry.type === 'folder') {
          await delivery.downloadPortableFolder(entry.path);
          tell('完整文件夹已下载');
        } else if (entry.id) {
          await delivery.downloadPortableDocument(entry.id);
          tell('完整文档已下载');
        }
      } finally {
        downloading.value = false;
      }
    } else if (action === 'download') {
      if (entry.type === 'office') {
        const link = document.createElement('a');
        link.href = '/api/office/documents/' + encodeURIComponent(entry.id) + '/download';
        link.download = entry.name;
        link.click();
      } else if (entry.type === 'file') downloadLibraryFile(entry.path);
      else if (entry.id) await downloadNote({ id: entry.id, relativePath: entry.path });
    } else if (((entry.type === 'file' || (entry.type === 'office' && !!entry.relativePath)) && (action === 'move' || action === 'delete')) ||
        (entry.type === 'folder' && action === 'move')) {
      const open = async () => {
        libraryFileError.value = '';
        libraryReferencesReady.value = false;
        updateLibraryReferences.value = true;
        libraryMoveRequestId = crypto.randomUUID();
        pendingFolderMove = undefined;
        libraryFileAction.value = { kind: action, entry, folder: destination ?? parentPath(entry.path), name: entry.name };
      };
      if ((entry.type === 'folder' && (note.value?.relativePath.startsWith(entry.path + '/') ||
          activeOffice.value?.relativePath?.startsWith(entry.path + '/'))) ||
          (entry.type === 'office' && activeOffice.value?.id === entry.id)) await guard(open, ++navigationIntent);
      else await open();
    } else if (action === 'delete' && entry.type === 'folder') {
      const confirm = async () => {
        folderDeleteTarget.value = { path: entry.path, requestId: crypto.randomUUID() };
        folderDeleteUncertain.value = false;
        dialogError.value = '';
      };
      if (note.value?.relativePath.startsWith(entry.path + '/') || (panel.value === 'office' && activeOffice.value?.relativePath?.startsWith(entry.path + '/'))) await guard(confirm, ++navigationIntent);
      else await confirm();
    } else if (action === 'move' && destination !== undefined && entry.type === 'note' && entry.id) {
      const intent = ++navigationIntent;
      await guard(async () => {
        const target = await api<NoteInfo>('/api/notes/' + encodeURIComponent(entry.id!) + '/meta');
        if (!currentIntent(intent)) return;
        if (target.relativePath !== entry.path || target.publication)
          throw Error('笔记位置已变化或仍在保存，请刷新后再移动。');
        moveTarget.value = target;
        movingNoteFromList = true;
        moveSuggestion.value = destination;
        moveOpen.value = true;
      }, intent);
    } else if ((action === 'move' || action === 'delete') && entry.id) {
      const apply = async () => {
        if (note.value?.id !== entry.id) await openNote(entry.id!);
        if (note.value?.id !== entry.id) return;
        if (action === 'move') await showMove();
        else confirmDelete();
      };
      if (note.value?.id !== entry.id) await guard(apply);
      else await apply();
    }
  });
}
const dialogError = ref('');
const searchMode = ref<'text' | 'semantic' | 'hybrid'>('hybrid'),
  searchDirectory = ref(''),
  searchDegraded = ref(false),
  searchReasons = ref<string[]>([]),
  vectorReady = ref(false);
const searchRecallLimited = computed(() => searchReasons.value.includes('RECALL_LIMIT'));
const searchFeedback = computed(() => searchRecallLimited.value
  ? '搜索结果已达到候选上限，结果可能不完整。请使用更精确的关键词或缩小目录范围后重试。'
  : '部分内容搜索或索引尚未准备好，结果可能不完整。');
const showSearchSettings = computed(() => !searchRecallLimited.value ||
  searchReasons.value.some((reason) => reason !== 'RECALL_LIMIT'));
const importFolder = ref('40-Resources'),
  importMode = ref<'single' | 'batch'>('single'),
  importBusy = ref(false),
  batchImportBusy = ref(false),
  downloading = ref(false),
  outlineOpen = ref(false);
const outlineDocked = ref(true), narrowDocument = ref(false);
const outlineWidth = ref(storedOutlineWidth());
function storedOutlineWidth() {
  try {
    const width = Number(localStorage.getItem('dooknow.outlineWidth'));
    if (Number.isFinite(width) && width >= 200 && width <= 420) return width;
  } catch {}
  return 228;
}
function saveOutlineWidth() {
  try { localStorage.setItem('dooknow.outlineWidth', String(outlineWidth.value)); } catch {}
}
const outlineTrigger = ref<InstanceType<typeof AButton>>();
const outlineUsesPopup = computed(() => narrowDocument.value || mode.value === 'split');
const compactNoteHeader = ref(false);
let documentResizeObserver: ResizeObserver | undefined;
function measureDocumentWidth() {
  const width = mainRef.value?.clientWidth;
  if (width) {
    narrowDocument.value = width <= 900;
    compactNoteHeader.value = width <= 800;
  }
}
function closeOutlineFromKeyboard() {
  outlineOpen.value = false;
  void nextTick(() => (outlineTrigger.value?.$el as HTMLButtonElement | undefined)?.focus());
}
watch(outlineUsesPopup, () => { outlineOpen.value = false; });
watch(mode, () => {
  outlineOpen.value = false;
});
const collapsedOutline = ref<OutlineHeading[]>([]);
watch(
  () => note.value?.id,
  () => {
    collapsedOutline.value = [];
    outlineOpen.value = false;
    propertiesOpen.value=false;backlinksOpen.value=false;diagramSaveContext.value=undefined;editorDialogSnapshot=undefined;
  },
);
const query = ref(''),
  searchBusy = ref(false),
  searchError = ref(''),
  contentSearchReady = ref(false),
  searchWaiting = ref(false),
  searchCursor = ref<string>(),
  results = ref<WorkspaceSearchResult[]>([]),
  assets = ref<any[]>([]);
const searchShortcutLabel = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⇧ ⌘ F' : 'Ctrl ⇧ F';
const sidebarSearch = ref(false);
const globalSearchButton = ref<HTMLButtonElement>();
let searchTrigger: HTMLElement | undefined;
const searching = computed(() => !quickCenter.value && !!query.value.trim());
const globalShortcutLabel = /Mac|iPhone|iPad/.test(globalThis.navigator?.platform || '') ? '⌘ K' : 'Ctrl K';
const searchOrigin = ref<{ query: string; mode: typeof searchMode.value; directory: string }>();
watch(quickCenter, shown => {
  if (shown || !searchOrigin.value) return;
  const original = searchOrigin.value;
  searchOrigin.value = undefined;
  query.value = original.query;
  searchMode.value = original.mode;
  searchDirectory.value = original.directory;
}, { flush: 'sync' });
function pinLibrarySearch(value: string) {
  searchOrigin.value = undefined;
  query.value = value;
  quickCenter.value = false;
  void focusNotebookSearch();
}

const searchInput = ref<{ focus: (options?: { cursor: 'all' }) => void }>();
const treeScroll = ref<HTMLElement>();
const treePullHandle = ref<HTMLElement>();
const searchHighlight = computed(() => searchHighlightPattern(query.value));
const searchScopeLabel = computed(() => {
  if (!contentSearchReady.value)
    return searchBusy.value || searchWaiting.value ? '已查文件名，正在查正文' : '仅文件名与路径';
  if (searchMode.value === 'semantic') return '文件名与语义结果';
  if (searchMode.value === 'hybrid' && !searchDegraded.value)
    return '文件名与正文 · 混合检索';
  return '文件名与正文';
});
let sidebarRevision = 0;
watch([query, drawer], () => { sidebarRevision++; }, { flush: 'sync' });
let viewEpoch = 0;
let alive = true, navigationIntent = 0;
const currentIntent = (intent: number) => alive && intent === navigationIntent;
watch(historyWriteLocked, (locked) => {
  // A navigation may already be awaiting an editor/draft flush when restore starts.
  if (locked) navigationIntent++;
}, { flush: 'sync' });
const draftIdentityReady = ref(false);
let draftIdentityGeneration = 0, signingOut = false;
let draftIdentityRequest: Promise<boolean> | undefined;
const currentView = (id: string, epoch: number) => note.value?.id === id && viewEpoch === epoch;
let searchTimer: ReturnType<typeof setTimeout>;
let searchRequest: AbortController | undefined;
let noticeTimer: ReturnType<typeof setTimeout>;
const pendingSave = ref<{
  noteId: string;
  requestId: string;
  content: string;
  expected: string;
  revisionId?: string;
}>();
const autoSaveBlocked = ref(false);
// Reverting to the old server text is still a new edit if a different write is in flight.
const changedDuringSave=computed(()=>{
  const pending=pendingSave.value;
  return !!pending&&!pending.revisionId&&pending.noteId===note.value?.id&&draft.value!==pending.content;
});
const dirty = computed(
  () => !!note.value && (boardDirty.value || editorComposing.value || largeDirty.value || changedDuringSave.value || draft.value !== savedContent.value),
);
watch(
  () => dirty.value || officeDirty.value,
  (value) => {
    gitUnsaved.value = value;
  },
  { immediate: true },
);
function currentDraftBase() {
  return noteDraftBase({ modifiedAt: note.value?.modifiedAt || '' });
}
const localDrafts = useNoteDraft(
  () => ({
    noteId: note.value?.id,
    baseRevision: currentDraftBase(),
    content: draft.value,
    dirty: dirty.value,
    enabled: noteInfo.value?.editorMode === 'full' && !primaryDiagram.value && !editorComposing.value,
  }),
  (text) => {
    // A restored draft can be based on an older disk version. Require an
    // explicit first save, just as the recovery prompt promises.
    autoSaveBlocked.value=true;
    draft.value = text;
  },
);
const draftScope = localDrafts.scope,
  recoveryDraft = localDrafts.recovered,
  draftLoading = localDrafts.loading,
  draftBusy = localDrafts.busy,
  draftError = localDrafts.error,
  draftSavedAt = localDrafts.savedAt;
provideShortcuts(draftScope,route=>{quickCenter.value=false;void goApp(route)});
const noteSaveLabel = computed(() => {
  if (busy.value) return '保存中';
  // The adjacent verification action covers the remote write. Only acknowledge a
  // local draft when its version still matches the entire current editor value.
  if (pendingSave.value && pendingSave.value.noteId === note.value?.id)
    return draftSavedAt.value ? '草稿在本机' : '保存待核对';
  if (recoveryDraft.value) return '待恢复草稿';
  if (canAutoSave.value) return '等待自动保存';
  if (draftSavedAt.value) return '草稿在本机';
  return dirty.value ? '未保存' : '原文已保存';
});
const localDraftMessage = computed(() => draftSavedAt.value
  ? `本地草稿已暂存 · ${new Date(draftSavedAt.value).toLocaleTimeString('zh-CN')} · ${pendingSave.value?.noteId === note.value?.id ? '请核对原文保存结果' : canAutoSave.value ? '等待自动保存' : '原文仍需手动保存'}`
  : '');
const expandedFolders = ref(new Set<string>());
const expandedStorageKey = computed(() => draftScope.value &&
  'dooknow.expanded-folders:' + JSON.stringify([draftScope.value.ownerId, draftScope.value.knowledgeId]));
watch(expandedStorageKey, (key) => {
  let paths: unknown;
  try { paths = key && JSON.parse(localStorage.getItem(key) || '[]'); } catch {}
  expandedFolders.value = new Set(Array.isArray(paths) ? paths.filter((path) => typeof path === 'string') : []);
}, { immediate: true });
watch([expandedStorageKey, selected], ([, path]) => {
  const parts = path.split('/');
  const next = new Set(expandedFolders.value);
  for (let length = 1; length < parts.length; length++) next.add(parts.slice(0, length).join('/'));
  if (next.size !== expandedFolders.value.size) expandedFolders.value = next;
}, { immediate: true });
watch(expandedFolders, (paths) => {
  const key = expandedStorageKey.value;
  try { if (key) localStorage.setItem(key, JSON.stringify([...paths])); } catch {}
});
function toggleExpandedFolder(path: string) {
  const next = new Set(expandedFolders.value);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  expandedFolders.value = next;
}
const formatDisabled = computed(
  () =>
    !note.value ||
    noteInfo.value?.editorMode !== 'full' ||
    mode.value === 'preview' ||
    !draftIdentityReady.value ||
    noteOpening.value ||
    editorTransfer.value ||
    draftLoading.value ||
    draftBusy.value ||
    !!recoveryDraft.value,
);
async function browseRoot() {
  const intent = ++navigationIntent;
  await run(() =>
    guard(async () => {
      await localDrafts.flush();
      if (!currentIntent(intent)) return;
      viewEpoch++;
      noteOpening.value = false;
      note.value = undefined;
      panel.value = 'empty';
      collection.value = 'notes';
      folder.value = '';
      selected.value = '';
      drawer.value = false;
      navigation.commit({});
    }, intent),
  );
}
const navigation = createWorkspaceNavigation({
  dirty: () => !!settingsRef.value?.hasUnsavedChanges() || historyWriteLocked.value || dirty.value || annotationsDirty.value || officeDirty.value || !!embeddedPrimaryId.value || !!appsRef.value?.hasUnsavedChanges(),
  canPreserveDraft: (route) => !annotationsDirty.value && !historyWriteLocked.value && !embeddedPrimaryId.value && (
    panel.value === 'office' ||
    (panel.value === 'apps' && (!!route.view || !dirty.value || route.note === note.value?.id)) ||
    (!appsRef.value?.hasUnsavedChanges() && (!!route.view || (!!route.note && note.value?.id === route.note)))),
  guard,
  apply: async (route) => {
    const intent = ++navigationIntent;
    const applied = await applyRoute(route, intent);
    // An invalidated route must restore the browser pointer as well as retain the view.
    return currentIntent(intent) ? applied : false;
  },
  error: showError,
  onState: (state) => {
    navigationState.value = state;
  },
});
function invalidateDraftIdentity() {
  draftIdentityGeneration++;
  draftIdentityReady.value = false;
  draftIdentityRequest = undefined;
}
function initializeDrafts(force = false): Promise<boolean> {
  if (!alive || signingOut) return Promise.resolve(false);
  if (force) invalidateDraftIdentity();
  if (draftIdentityReady.value) return Promise.resolve(true);
  if (draftIdentityRequest) return draftIdentityRequest;
  const generation = ++draftIdentityGeneration;
  const current = () => alive && generation === draftIdentityGeneration;
  draftIdentityRequest = (async () => {
    try {
      const [session, status] = await Promise.all([
        api('/api/auth/get-session'),
        api('/api/platform/status'),
      ]);
      if (!session?.user?.id || !status.knowledgeRoot)
        throw new Error('未能确认本地草稿所属账户与知识库，请手动保存原文。');
      const identity = JSON.stringify([status.knowledgeRoot, status.bindingVersion]);
      const knowledgeId = crypto.subtle
        ? Array.from(
            new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))),
            (x) => x.toString(16).padStart(2, '0'),
          ).join('')
        : identity;
      if (!current()) return false;
      localDrafts.setup({ ownerId: session.user.id, knowledgeId });
      draftIdentityReady.value = true;
      draftError.value = '';
      return true;
    } catch (cause) {
      if (!current()) return false;
      draftError.value =
        cause instanceof Error ? cause.message : '本地草稿保护暂不可用，请手动保存原文。';
      throw cause;
    } finally {
      if (current()) draftIdentityRequest = undefined;
    }
  })();
  return draftIdentityRequest;
}
async function applyRoute(route: WorkspaceRoute, intent = ++navigationIntent) {
  if (!(route.view === 'settings' && route.section === activeSetting.value) && !allowSettingsLeave(intent)) return false;
  if (route.file !== activeOffice.value?.id && !allowOfficeLeave(intent)) return false;
  if (historyWriteLocked.value) return false;
  if (!currentIntent(intent)) return false;
  const continuingTasks = route.view === 'apps' && sameTaskWorkspace(route);
  if (panel.value === 'apps' && !continuingTasks && !await confirmAppLeave(intent)) return false;
  const nextAppSection = route.view === 'apps' && !route.tool ? await resolveAppSection(route.app, route.appSection, route) : 'overview';
  if (!currentIntent(intent)) return false;
  if (continuingTasks && (await appsRef.value?.requestSectionLeave(nextAppSection as ToDooAppSection)) === false) return false;
  if (!currentIntent(intent)) return false;
  if (route.file) return openOfficeById(route.file, false, intent);
  if (route.note && ['settings', 'trash', 'apps', 'collection'].includes(panel.value) && note.value?.id === route.note) {
    if (!await initializeDrafts() || !currentIntent(intent)) return;
    panel.value = 'note';
    drawer.value = false;
    await nextTick();
    if (!currentIntent(intent)) return;
  }
  if (route.note) {
    if (note.value?.id === route.note) {
      if (noteOpening.value) {
        viewEpoch++;
        noteOpening.value = false;
        await nextTick();
        if (!currentIntent(intent)) return;
      }
      if(route.fragment)await revealFragment(route.fragment);
      else if(route.line)revealLine(route.line);
    } else await openNote(route.note, route.line, false, false, intent, route.fragment);
    return;
  }
  if (route.view === 'recent' || route.view === 'favorites') return showCollection(route.view, false, intent);
  if (route.view === 'apps') {
    sourceApp = undefined;
    appNavigationMemory.remember(route);
    appsLocation.value = appLocation(route);
    appsApp.value = route.app; appsSection.value = nextAppSection;
    const selection = toDooRouteSelection(route);
    if (route.app === 'to-doo' && !route.appSection && nextAppSection === 'tasks' &&
        !Object.values(selection).some(value => value !== undefined)) selection.taskFilter = 'today';
    toDooSelection.value = selection;
    return openApps(false, intent);
  }
  if (route.view === 'trash') return openTrash(false, intent);
  if (route.view === 'settings') return settings(route.section, false, intent, route.libraryTab || 'files');
  if (route.folder && !treeLoaded.value) await refresh();
  if (!currentIntent(intent) || (route.folder && !treeLoaded.value)) return;
  const entry = route.folder
    ? flat.value.find((item) => item.type === 'folder' && item.path === route.folder)
    : undefined;
  if (entry) return select(entry, false, intent);
  await guard(async () => {
    await localDrafts.flush();
    if (!currentIntent(intent)) return;
    viewEpoch++;
    noteOpening.value = false;
    note.value = undefined;
    panel.value = 'empty';
    collection.value = 'notes';
    folder.value = '';
    selected.value = '';
  }, intent);
}
let stopFeaturePoll: (() => void) | undefined;
let stopCollectionPoll: (() => void) | undefined;
let stopGitPoll: (() => void) | undefined;
function workspaceChanged(event: Event) {
  void refreshGitStatus().catch(() => {});
  const change = (event as CustomEvent<WorkspaceChangeDetail>).detail;
  const id = change?.scope === 'workspace' ? note.value?.id : change?.noteId;
  void run(async () => {
    await refresh();
    if (id && note.value?.id === id) {
      if (dirty.value) {
        staleHistoryBase.value = { noteId: id, modifiedAt: note.value.modifiedAt };
        tell('原文已更新，当前未保存草稿会保留，请重新核对版本');
      }
      else await openNote(id, noteLine.value, false, true);
    }
  });
}
const md = new MarkdownIt({ html: false, linkify: true }).use(markdownStyles).use(markdownTasks).use(knowledgeMarkdown).use(previewSource).use(diagramFences);
async function syncCheck(item:ReturnType<typeof mismatches>[number], direction:'note'|'task', version:string, offset:number){
  if(busy.value || editorComposing.value || !note.value || noteInfo.value?.editorMode!=='full')
    throw Error('请等当前编辑操作结束后再同步。');
  const {id, modifiedAt}=note.value, epoch=viewEpoch;
  await editorRef.value?.flush();
  if (!currentView(id, epoch) || !linkedTasks.value) return;
  const content=draft.value;
  if (direction==='task' && dirty.value) throw Error('请先保存笔记，再把勾选状态同步到 To Doo。');
  const [source, page]=await Promise.all([
    api<NoteDocument>(`/api/notes/${id}`),
    api<NoteTaskPage>('/api/to-doo/note-tasks','POST',{noteId:id,offset}),
  ]);
  if (!currentView(id,epoch) || !linkedTasks.value) return;
  if (busy.value || editorComposing.value || source.modifiedAt!==modifiedAt || source.content!==savedContent.value ||
    note.value?.modifiedAt!==modifiedAt || draft.value!==content || (direction==='task' && dirty.value))
    throw Error('原文发生变化，请核对最新内容再同步。');
  const linked = page.items[0];
  if (page.version!==version || !linked || linked.task!==item.task.task ||
    linked.occurrence!==item.task.occurrence || linked.revision!==item.task.revision || linked.status!==item.task.status)
    throw Error('关联任务已更新，请核对最新状态再同步。');
  const current = mismatches(allChecks.value, [linked]).find(c=>c.check.from===item.check.from && c.check.text===item.check.text);
  if (!current) throw Error('待办位置发生变化，请重新核对。');
  if (direction==='task') {
    await api('/api/to-doo/commands','POST',{
      action:'set_occurrence_status',requestId:crypto.randomUUID(),
      payload:{ id:linked.occurrence, expectedRevision:linked.revision, status:current.done?'done':'todo' },
    });
    window.dispatchEvent(new Event('dooknow-to-doo-changed'));
    return;
  }
  draft.value=changeCheck(content,current.check,linked.status==='done');
  linkedTasks.value=false;
  await save();
}
const allChecks=computed(()=>{
  if(!linkedTasks.value||noteInfo.value?.editorMode!=='full')return [];
  const source=draft.value;
  const start=frontmatterRange(source)?.end||0;
  const lines=source.split('\n'), offsets:number[]=[];
  let pos=0;
  for(const line of lines){ offsets.push(pos);pos+=line.length+1; }
  const body=source.slice(0,start).replace(/[^\n]/g,' ')+source.slice(start);
  return md.parse(body,{}).flatMap(token=>{
    const marker=token.children?.[0];
    if(marker?.type!=='task_marker'||!token.map)return [];
    const i=token.map[0],text=lines[i]?.trim();
    if(!text||!text.replace(/^\s*(?:[-*+]|\d+[.)])\s+\[ \]\s*/,'').trim())return [];
    return [{text,line:i+1,from:offsets[i],to:offsets[i]+lines[i].length}];
  });
});
const uncheckedLines=computed(()=>allChecks.value.filter(c=>/^(?:[-*+]|\d+[.)])\s+\[ \]/.test(c.text)));
const flatten = (items: TreeEntry[]): TreeEntry[] =>
  items.flatMap((x) => [x, ...(x.children ? flatten(x.children) : [])]);
const flat = computed(() => flatten(tree.value));
const folders = computed(() => [
  { label: '知识库根目录', value: '' },
  ...flat.value.filter((x) => x.type === 'folder').map((x) => ({ label: x.path, value: x.path })),
]);
const folderEntries = computed(() => {
  if (!folder.value) return [];
  return flat.value.find((x) => x.path === folder.value)?.children || [];
});
const libraryOrder = useLibraryOrder(draftScope, folder, tell);
const { folderSort, rootManual, sortEntries } = libraryOrder;
const sortedFolderEntries = computed(() => sortEntries(folderEntries.value, folder.value));
const entriesByPath = computed(() => new Map(flat.value.map(entry => [entry.path, entry])));
function expandPath(path: string) {
  if (!path || expandedFolders.value.has(path)) return;
  const parts = path.split('/');
  const expanded = new Set(expandedFolders.value);
  for (let n = 1; n <= parts.length; n++) expanded.add(parts.slice(0, n).join('/'));
  expandedFolders.value = expanded;
}
function recordRelocation(from: string, to: string) {
  libraryOrder.relocated(from, to);
  if (parentPath(from) !== parentPath(to)) expandPath(parentPath(to));
}
const { pointerdown: libraryPointerDown, keydown: libraryOrderKey } = useLibraryDrag({
  enabled: () => !!draftScope.value && treeLoaded.value && !treeRefreshing.value && !busy.value &&
    !noteOpening.value && !libraryFileBusy.value && !libraryFileAction.value && !moveOpen.value,
  entry: path => entriesByPath.value.get(path),
  siblings: parent => sortEntries(parent ? entriesByPath.value.get(parent)?.children ?? [] : tree.value, parent),
  reorder: libraryOrder.reorder,
  move: (entry, destination) => void treeAction(entry, 'move', destination),
  expand: expandPath,
});
const folderFilter = ref('');
const folderMode=ref<'files'|'table'|'cards'|'board'|'calendar'>('files');
const folderModeKey=computed(()=>draftScope.value && 'dooknow.folder-view:'+JSON.stringify([draftScope.value.ownerId,draftScope.value.knowledgeId,folder.value]));
watch(folderModeKey,key=>{
  folderMode.value='files';
  try {
    const saved=key&&localStorage.getItem(key);
    if(saved==='table'||saved==='cards'||saved==='board'||saved==='calendar')folderMode.value=saved;
  } catch {}
},{immediate:true});
function rememberFolderMode(){
  if(folderModeKey.value)try{localStorage.setItem(folderModeKey.value,folderMode.value)}catch{}
}
watch(folder, () => { folderFilter.value = ''; });
const filteredEntries = computed(() => {
  const needle = folderFilter.value.trim().normalize('NFKC').toLowerCase();
  return needle
    ? sortedFolderEntries.value.filter(entry => entry.name.normalize('NFKC').toLowerCase().includes(needle))
    : sortedFolderEntries.value;
});
const notesByPath = computed(() => new Map(flat.value.filter(item => item.type === 'note').map(item => [item.path, item])));
const assetsByPath = computed(() => new Map(assets.value.map(asset => [asset.relativePath, asset])));
function localPath(url: string, base = note.value?.relativePath || '') {
  const target = markdownDestination(url, base);
  return target?.kind === 'local' ? target.path : '';
}
function resolveEditorImage(url:string){const asset=assetsByPath.value.get(localPath(url));return asset?`/api/assets/${asset.id}`:undefined;}
let pendingFragment: {noteId:string;epoch:number;fragment:string} | undefined;
async function revealFragment(fragment: string) {
  const noteId=note.value?.id,epoch=viewEpoch;
  if(!noteId)return;
  let id: string;
  try { id = decodeURIComponent(fragment.slice(1)); } catch { return; }
  await nextTick();
  if(!currentView(noteId,epoch))return;
  if(!previewRef.value&&!editorRef.value){pendingFragment={noteId,epoch,fragment};return;}
  pendingFragment=undefined;
  if (previewRef.value) {
    const target = [...previewRef.value.querySelectorAll<HTMLElement>('[id]')].find(element => element.id === id);
    if (target) { target.scrollIntoView({block:'start'}); return; }
  }
  const line = markdownAnchorLines(md.parse(draft.value, {})).get(id) ?? Number(/^L([1-9]\d*)$/.exec(id)?.[1]);
  if (line) revealLine(line);
}
watch([previewRef,editorRef],()=>{
  if(pendingFragment&&currentView(pendingFragment.noteId,pendingFragment.epoch))void revealFragment(pendingFragment.fragment);
});
async function openMarkdownNote(id: string, fragment: string) {
  const line=Number(fragment.match(/^#L([1-9]\d{0,6})$/)?.[1]);
  if(line){if(note.value?.id===id)revealLine(line);else await openNote(id,line);return;}
  if (note.value?.id !== id) return openNote(id, undefined, true, false, ++navigationIntent, fragment, mode.value);
  if (!fragment) return;
  navigation.commit({ note: id, fragment });
  await revealFragment(fragment);
}
function openEditorLink(url: string) {
  const destination = markdownDestination(url, note.value?.relativePath || '');
  if (destination?.kind === 'fragment') {
    const id=note.value?.id;
    if(id)void run(() => openMarkdownNote(id,destination.fragment));
    return;
  }
  if (destination?.kind === 'external') {
    if (/^(?:https?:\/\/|\/\/)/i.test(url)) window.open(url,'_blank','noopener,noreferrer');
    else tell('未找到此链接对应的笔记或附件，可在链接设置中核对地址');
    return;
  }
  if (destination?.kind === 'local') {
    const target = notesByPath.value.get(destination.path), asset = assetsByPath.value.get(destination.path);
    const pdf=flat.value.find(e=>e.path===destination.path&&e.type==='office'&&e.fileType==='pdf');
    if(pdf?.id){openOfficePage(pdf.id,Number(destination.fragment.match(/^#page=([1-9]\d{0,5})$/)?.[1])||1);return;}
    if (target?.id) { void run(() => openMarkdownNote(target.id!, destination.fragment)); return; }
    if (asset) { window.open(`/api/assets/${asset.id}`,'_blank','noopener,noreferrer'); return; }

  }
  tell('未找到此链接对应的笔记或附件，可在链接设置中核对地址');
}
const preview = computed(() => {
  // The watcher also reads this computed value. Do not parse an unmounted pane.
  if (mode.value === 'edit') return '';
  const tokens = md.parse(draft.value, {});
  markdownAnchorLines(tokens);
  const visit = (list: typeof tokens) => {
    for (const t of list) {
      if (t.type === 'image' || t.type === 'link_open') {
        const attr = t.type === 'image' ? 'src' : 'href', url = String(t.attrGet(attr) || '');
        const destination = markdownDestination(url, note.value?.relativePath || '');
        if (destination?.kind === 'fragment' && t.type === 'link_open') {
          // Includes Markdown's footnote reference and back-reference targets.
        } else if (destination?.kind === 'external' && t.type === 'link_open' && /^(?:https?:\/\/|\/\/)/i.test(url)) {
          t.attrSet('target', '_blank'); t.attrSet('rel', 'noopener noreferrer');
        } else if (destination?.kind === 'local') {
          const asset = assetsByPath.value.get(destination.path), target = notesByPath.value.get(destination.path);
          if (asset) {
            if (t.type === 'image') deferImageSource(t, `/api/assets/${asset.id}`);
            else t.attrSet(attr, `/api/assets/${asset.id}${destination.fragment}`);
          } else if(t.type==='link_open' && /\.pdf$/i.test(destination.path)){
            const pdf=flat.value.find(e=>e.path===destination.path&&e.type==='office'&&e.fileType==='pdf');
            t.attrSet(attr,pdf?.id?'?file='+encodeURIComponent(pdf.id)+destination.fragment:'');
            if(pdf?.id)t.attrSet('data-pdf-id',pdf.id);
          } else if (target?.id && t.type === 'link_open') {
            t.attrSet(attr, `?note=${encodeURIComponent(target.id)}${destination.fragment}`);
            t.attrSet('data-note-id', target.id);
          } else t.attrSet(attr, '');
        } else t.attrSet(attr, '');
      }
      if (t.children && t.type !== 'image') visit(t.children);
    }
  };
  visit(tokens);
  return DOMPurify.sanitize(md.renderer.render(tokens, md.options, {}), { ADD_ATTR: ['target'] });
});
watch([preview,mode,previewRef],async(_value,_old,onCleanup)=>{
  const container=previewRef.value;
  if(container)onCleanup(()=>clearDiagrams(container));
  await nextTick();
  if(container&&previewRef.value===container)syncDiagrams(container,{noteId:note.value?.id,editable:mode.value!=='preview'});
},{flush:'post'});
function onBoardSaved(document:NoteDocument){
  if(note.value?.id!==document.id)return;
  note.value=document;draft.value=document.content;savedContent.value=document.content;
}
async function openBoardPicker(){
  if(!note.value)return;
  try{await editorRef.value?.flush();
    boardInsertTarget={id:note.value.id,epoch:viewEpoch,content:draft.value,selection:editorRef.value!.selection()};
    boardPickerOpen.value=true;
  }catch(cause){showError(cause);}
}
function insertBoard(id:string){
  const target=boardInsertTarget;
  if(!target||!currentView(target.id,target.epoch)||draft.value!==target.content){tell('正文已变化，请重新选择白板插入位置');return;}
  if(!editorRef.value?.insertAsset(whiteboardFence(id),target.selection)){tell('请重新选择正文中的插入位置');return;}
  boardPickerOpen.value=false;boardInsertTarget=undefined;
}
async function newBoard(content=JSON.stringify(emptyWhiteboard())){
  const parent=folder.value||'00-Inbox';
  if(!flat.value.some(item=>item.type==='folder'&&item.path===parent)){
    try{await api('/api/folders','POST',{parent:'',name:parent});}
    catch(cause){if(!(cause instanceof ApiError)||cause.status!==409)throw cause;}
    await refresh();
  }
  const stem=[...(note.value?.title||'未命名').replace(/[\u0000-\u001f/\\:]/g,' ').trim()].slice(0,35).join('')+'白板';
  const paths=new Set(flat.value.map(item=>item.path));let count=1;
  while(paths.has(parent+'/'+stem+(count===1?'':' ('+count+')')+'.md'))count++;
  const created=await createPrimaryDocument(draftScope.value!,{path:parent+'/'+stem+(count===1?'':' ('+count+')')+'.md',type:'whiteboard',title:stem,requestId:crypto.randomUUID(),source:content});
  await refresh();return created;
}
async function createInlineBoard(){
  if(boardCreating.value)return;boardCreating.value=true;
  try{const created=await newBoard();insertBoard(created.id);if(!boardPickerOpen.value)embeddedPrimaryId.value=created.id;}
  catch(cause){showError(cause);}finally{boardCreating.value=false;}
}
async function openDiagramEvent(event:Event){
  const detail=(event as CustomEvent).detail,originId=note.value?.id,originEpoch=viewEpoch;
  if(embeddedPrimaryId.value||boardCreating.value)return;
  try{
    await editorRef.value?.flush();
    if(detail?.mermaid){
      boardCreating.value=true;tell('正在转换为白板…');
      const scene=await (await import('../whiteboards/canvas')).mermaidScene(detail.mermaid);
      if(note.value?.id!==originId||viewEpoch!==originEpoch)return;
      const created=await newBoard(JSON.stringify(scene));
      if(note.value?.id===originId&&viewEpoch===originEpoch)embeddedPrimaryId.value=created.id;
      notice.value='';
    }else if(typeof detail?.id==='string'&&whiteboardId(detail.id)){const target=await api<NoteDocument>('/api/notes/'+detail.id);if(note.value?.id!==originId||viewEpoch!==originEpoch)return;if(target.documentType==='whiteboard'&&note.value?.id===target.id)return;if(target.documentType==='whiteboard')embeddedPrimaryId.value=detail.id;}
  }catch(cause){showError(cause);}finally{boardCreating.value=false;}
}
const portableBusy=ref(false);
type PortableDiagramEvent={kind:'svg'|'mermaid'|'excalidraw';code:string;noteId?:string;boardId?:string;sourceId?:string;sourceLine?:number;sourceContent?:string;png:Blob};
async function portableDiagram(event:Event){
  const detail=(event as CustomEvent<PortableDiagramEvent>).detail;
  if(!detail||!['svg','mermaid','excalidraw'].includes(detail.kind)||!(detail.png instanceof Blob)||!note.value||
    formatDisabled.value||portableBusy.value||detail.noteId&&detail.noteId!==note.value.id)return;
  const id=note.value.id,epoch=viewEpoch;portableBusy.value=true;
  try{
    const snapshot=await editorRef.value?.flush();
    if(!snapshot||!currentView(id,epoch))return;
    const range=findDiagramRange(snapshot.markdown,{kind:detail.kind,code:detail.code,line:detail.sourceLine,
      range:detail.sourceId?editorRef.value?.diagramRange(detail.sourceId):undefined});
    const source=detail.kind==='excalidraw'?detail.sourceContent:detail.code;
    if(!source)throw Error('图形源文件尚未读取，请重试');
    const {persistDiagramPreview}=await import('../diagrams/persist-preview');
    const result=await persistDiagramPreview({noteId:id,notePath:note.value?.relativePath,kind:detail.kind,source,png:detail.png});
    if(!currentView(id,epoch))return;
    const current=await editorRef.value?.flush();
    if(!current||current.markdown!==snapshot.markdown){tell('图形附件已准备，正文已变化，请重新生成以确认位置');return;}
    const attachments=await api(`/api/notes/${id}/assets`);
    if(!currentView(id,epoch))return;
    assets.value=attachments;
    const next=withDiagramPreview(snapshot.markdown,range,result.preview.markdownPath,result.source?.markdownPath,{kind:detail.kind,codeHash:await hashDiagramCode(detail.code),sourceHash:result.sourceHash});
    if((await collectCurrentDiagramSaveNeeds(next,next,id)).some(need=>need.kind==='excalidraw'))throw Error('白板设计已变化，请重新生成通用预览');
    if(!currentView(id,epoch)||!editorRef.value?.replaceMarkdown(next,snapshot.markdown))throw Error('正文已变化，请重新确认图形位置');
    tell('通用预览已插入，请手动保存笔记');
  }catch(cause){showError(cause);}finally{portableBusy.value=false;}
}
async function editDiagramSource(event:Event){
  const detail=(event as CustomEvent<PortableDiagramEvent>).detail;
  if(!note.value||detail.noteId&&detail.noteId!==note.value.id||formatDisabled.value)return;
  const id=note.value.id,epoch=viewEpoch;
  try{
    const snapshot=await editorRef.value?.flush();if(!snapshot||!currentView(id,epoch))return;
    const range=findDiagramRange(snapshot.markdown,{kind:detail.kind,code:detail.code,line:detail.sourceLine,
      range:detail.sourceId?editorRef.value?.diagramRange(detail.sourceId):undefined});
    await switchEditing('source',range.from);
  }catch(cause){showError(cause);}
}
function tell(s: string) {
  notice.value = s;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.value = ''), 4000);
}
function showError(cause: unknown) {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (
    createOpen.value ||
    shareOpen.value ||
    deleteOpen.value ||
    folderDeleteTarget.value ||
    revisionsOpen.value ||
    leaveOpen.value ||
    conflict.value
  )
    dialogError.value = message;
  else error.value = message;
}
async function run(fn: () => Promise<void>) {
  error.value = '';
  dialogError.value = '';
  try {
    await fn();
  } catch (cause) {
    showError(cause);
  }
}
async function refreshStudioTree() {
  if (treeRefreshing.value && treeRefreshRequest) return treeRefreshRequest;
  const epoch = treeRefreshEpoch;
  let tag = '';
  const entries = await api<TreeEntry[] | null>('/api/tree', 'GET', undefined, {
    treeTag: treeLoaded.value ? treeTag : undefined,
    onTreeTag: value => { tag = value; },
  });
  if (!entries || !alive || epoch !== treeRefreshEpoch || panel.value !== 'apps') return;
  collectionFeed.observeFavorites(flatten(entries));
  treeTag = tag;
  tree.value = entries;
  treeLoaded.value = true;
}
async function refresh() {
  const epoch = ++treeRefreshEpoch;
  treeRefreshing.value = true;
  const request = (async () => {
    let tag = '';
    const [ready, entries] = await Promise.all([
      initializeDrafts(), api<TreeEntry[]>('/api/tree', 'GET', undefined, { onTreeTag: value => { tag = value; } }),
    ]);
    if (!ready || !alive || epoch !== treeRefreshEpoch) return;
    collectionFeed.observeFavorites(flatten(entries));
    treeTag = tag;
    tree.value = entries;
    treeLoaded.value = true;
    const clip=takeClip();
    if(clip){incomingClip.value=clip; openWebCapture();}
  })().finally(() => {
    // Only the latest read owns the indicator, including reads invalidated by a mutation.
    if (treeRefreshRequest === request) treeRefreshing.value = false;
  });
  treeRefreshRequest = request;
  let waiting = request;
  // Initial folder lookup needs a published tree. A superseded read must join
  // the current read, rather than returning an empty directory as success.
  for (;;) {
    await waiting;
    if (!alive || treeLoaded.value || !treeRefreshRequest || waiting === treeRefreshRequest) return;
    waiting = treeRefreshRequest;
  }
}
let collectionRefreshing = false;
async function refreshCollection() {
  const kind = collection.value;
  if (
    kind === 'notes' ||
    document.hidden ||
    collectionRefreshing ||
    ['settings', 'trash', 'apps'].includes(panel.value)
  )
    return;
  collectionRefreshing = true;
  try {
    await collectionFeed.checkForUpdates(kind);
    if (
      panel.value === 'collection' && collection.value === kind &&
      collectionFeed.updated.value && collectionFeed.scrollTop.value < 80
    ) await collectionFeed.refresh();
  } catch (cause) {
    showError(cause);
  } finally {
    collectionRefreshing = false;
  }
}
async function openNote(id: string, location?: number | { line: number; query: string }, syncUrl = true, preserveDraft = false, intent = ++navigationIntent, fragment?: string, linkedMode?: 'edit' | 'preview' | 'split') {
  const sidebarAtOpen = sidebarRevision;
  const line = typeof location === 'number' ? location : location?.line;
  const matchQuery = typeof location === 'object' ? location.query : undefined;
  if (!currentIntent(intent) || !await initializeDrafts() || !currentIntent(intent)) return;
  await guard(async () => {
    const useDefaultMode = note.value?.id !== id;
    const originalDraft = draft.value,
      originalSaved = savedContent.value;
    await localDrafts.flush();
    if (!currentIntent(intent)) return;
    const epoch = ++viewEpoch;
    noteOpening.value = true;
    try {
      let meta = await api<NoteInfo>(`/api/notes/${id}/meta`);
      if (!currentIntent(intent)) return;
      if ((meta.readState === 'unknown' || meta.readState === 'preparing') && meta.sizeBytes <= 1024 * 1024) {
        const prep = await api<FileReply<OutlinePage>>(`/api/notes/${id}/outline`);
        if (prep.kind === 'accepted') {
          let op = prep.operation;
          while (['queued', 'running'].includes(op.status)) {
            await new Promise((r) => setTimeout(r, 1000));
            if (epoch !== viewEpoch || !currentIntent(intent)) return;
            op = await api<FileOperation>(`/api/operations/${op.operationId}`);
          }
        }
        meta = await api<NoteInfo>(`/api/notes/${id}/meta`);
      }
      const documentRequest: Promise<NoteDocument> =
        meta.editorMode === 'full'
          ? api<NoteDocument>(`/api/notes/${id}`)
          : Promise.resolve({
              id: meta.id,
              title: meta.title,
              relativePath: meta.relativePath,
              content: '',
              modifiedAt: meta.modifiedAt,
              updatedAt: new Date().toISOString(),
              shared: meta.shared,
            });
      const [n, attachments] = await Promise.all([
        documentRequest,
        api<any[]>(`/api/notes/${id}/assets`).catch(() => []),
      ]);
      if (epoch !== viewEpoch || !currentIntent(intent) || !draftIdentityReady.value) return;
      if (
        preserveDraft &&
        (dirty.value || draft.value !== originalDraft || savedContent.value !== originalSaved)
      ) {
        if (note.value?.id === id) staleHistoryBase.value = { noteId: id, modifiedAt: note.value.modifiedAt };
        tell('原文已更新，当前未保存草稿会保留，请重新核对版本');
        return;
      }
      if (meta.editorMode === 'full' && (!meta.documentType||meta.documentType==='markdown')) localDrafts.prepare();
      // Keep the current editor and its undo history while a different note is loading.
      editorGeneration.value = epoch;
      note.value = n;
      if (staleHistoryBase.value?.noteId === id) staleHistoryBase.value = undefined;
      noteInfo.value = meta;
      largeDirty.value = false;
      boardDirty.value = false;
      draft.value = n.content;
      savedContent.value = n.content;
      selected.value = n.relativePath;
      folder.value = n.relativePath.includes('/')
        ? n.relativePath.split('/').slice(0, -1).join('/')
        : '';
      assets.value = attachments;
      const preserveSidebar = sidebarRevision !== sidebarAtOpen;
      if (!preserveDraft) {
        // Finishing this read must preserve a newer search or reopened sidebar.
        if (!preserveSidebar) drawer.value = false;
        panel.value = 'note';
      }
      if (useDefaultMode) mode.value = linkedMode ?? editorPreferences.mode;
      noteLine.value = preserveSidebar ? undefined : line;
      if (syncUrl) navigation.commit({ note: id, line, fragment });
      const sidebarBeforeDraftLoad = sidebarRevision;
      if (meta.editorMode === 'full' && (!meta.documentType||meta.documentType==='markdown')) await localDrafts.load(id, currentDraftBase(), n.content);
      if (epoch !== viewEpoch || !currentIntent(intent)) return;
      if (sidebarRevision !== sidebarBeforeDraftLoad) noteLine.value = undefined;
      // A mounted read-only editor can accept a model selection but cannot
      // establish DOM focus. Apply its editable state before revealing a target.
      noteOpening.value = false;
      await nextTick();
      if (epoch !== viewEpoch || !currentIntent(intent)) return;
      const navigateEditor = !preserveSidebar && sidebarRevision === sidebarBeforeDraftLoad && !drawer.value;
      if (line) revealLine(line, navigateEditor, matchQuery);
      if (fragment && navigateEditor) await revealFragment(fragment);
    } finally {
      if (epoch === viewEpoch) noteOpening.value = false;
    }
  }, intent);
}
async function select(entry: TreeEntry, syncUrl = true, intent = entry.type === 'file' ? navigationIntent : ++navigationIntent) {
  if (entry.type === 'file') {
    openLibraryEntry(entry);
    return;
  }
  await run(async () => {
    if (!currentIntent(intent)) return;
    if (entry.type === 'note' && entry.id === note.value?.id && panel.value === 'collection') {
      if (noteOpening.value) viewEpoch++;
      noteOpening.value = false;
      panel.value = 'note';
      drawer.value = false;
      if (syncUrl) navigation.commit({ note: entry.id, line: noteLine.value });
    } else if (entry.type === 'note') await openNote(entry.id!, undefined, syncUrl, false, intent);
    else if (entry.type === 'office') await openOffice(entry, syncUrl, intent);
    else
      await guard(async () => {
        if (!currentIntent(intent)) return;
        viewEpoch++;
        noteOpening.value = false;
        folder.value = entry.path;
        collection.value = 'notes';
        selected.value = entry.path;
        note.value = undefined;
        drawer.value = false;
        panel.value = 'folder';
        if (syncUrl) navigation.commit({ folder: entry.path });
      }, intent);
  });
}
const leaveOpen = ref(false);
let pendingNavigation: (() => Promise<void>) | undefined;
async function guard(fn: () => Promise<void>, intent = navigationIntent) {
  if (!allowSettingsLeave(intent) || !allowAnnotationLeave() || !allowOfficeLeave(intent)) return;
  if (historyWriteLocked.value) return;
  if (panel.value === 'apps' && !await confirmAppLeave(intent)) return;
  if(embeddedPrimaryId.value){await embeddedPrimaryRef.value?.requestClose();return;}
  if(primaryDiagram.value) await diagramRef.value?.settleSave();
  if(noteInfo.value?.editorMode === 'full') {try {await editorRef.value?.flush();}catch(cause){showError(cause);if(!dirty.value)return;}}
  if (!currentIntent(intent)) return;
  const apply = async () => { if (currentIntent(intent)) await fn(); };
  if (dirty.value) {
    pendingNavigation = apply;
    leaveOpen.value = true;
  } else await apply();
}
async function leave(action: 'save' | 'discard' | 'cancel') {
  if (action === 'cancel') {
    leaveOpen.value = false;
    pendingNavigation = undefined;
    return;
  }
  if (action === 'save') {
    await save();
    if (dirty.value) return;
  } else {
    try {
      await localDrafts.discard();
      await largeRef.value?.discard();
      await diagramRef.value?.discard();
    } catch (cause) {
      showError(cause);
      return;
    }
    draft.value = savedContent.value;
    largeDirty.value = false;
  }
  leaveOpen.value = false;
  const fn = pendingNavigation;
  pendingNavigation = undefined;
  if (fn) await run(fn);
}
const conflict = ref<{ version: string; opened: string; content: string; revisionId?: string }>(),
  latest = ref(''),
  latestOpen = ref(false);
async function onLargeSaved(meta: NoteInfo) {
  const epoch = viewEpoch;
  if (!currentView(meta.id, epoch)) return;
  if (meta.editorMode === 'full') {
    try {
      const document = await api<NoteDocument>(`/api/notes/${meta.id}`);
      if (!currentView(meta.id, epoch)) return;
      localDrafts.prepare();
      note.value = document;
      draft.value = document.content;
      savedContent.value = document.content;
      largeDirty.value = false;
      noteInfo.value = meta;
      await localDrafts.load(meta.id, currentDraftBase(), document.content);
    } catch {
      if (currentView(meta.id, epoch))
        error.value = '片段已保存；读取普通编辑器正文失败，请重新打开笔记';
    }
  } else {
    noteInfo.value = meta;
    note.value!.modifiedAt = meta.modifiedAt;
    note.value!.title = meta.title;
  }
}
async function prepareLargeTransition(submitted: string) {
  editorTransfer.value = true;
  await nextTick();
  const version = await localDrafts.flush();
  if (draft.value !== submitted && !version)
    throw new Error('原文已保存，但后续输入未能暂存。请复制当前内容后再重新打开笔记。');
  if (draft.value === submitted && note.value) await localDrafts.clearSaved(note.value.id, version);
}
async function checkSave(): Promise<'succeeded' | 'failed' | undefined> {
  const pending = pendingSave.value,
    epoch = viewEpoch;
  if (!pending || busy.value) return;
  if(pending.revisionId&&primaryDiagram.value){
    if(!currentView(pending.noteId,epoch))throw new Error('请返回原图形文档后核对恢复结果');
    await save(pending.expected,pending.content,pending.revisionId,pending);
    return !pendingSave.value&&!error.value&&!dialogError.value&&!conflict.value?'succeeded':undefined;
  }
  busy.value = true;
  try {
    let op: FileOperation & { result?: { modifiedAt: string } };
    try {
      op = await api(`/api/operations?requestId=${encodeURIComponent(pending.requestId)}`);
    } catch (cause) {
      if (
        !(cause instanceof ApiError) ||
        cause.status !== 404 ||
        cause.data.code !== 'OPERATION_NOT_FOUND'
      )
        throw cause;
      if (!currentView(pending.noteId, epoch))
        throw new Error('请返回原笔记后重试保存，当前草稿已保留。');
      await save(pending.expected, pending.content, pending.revisionId, pending);
      return;
    }
    if (op.status === 'succeeded') {
      if (note.value && currentView(pending.noteId, epoch)) {
        const meta = await api<NoteInfo>(`/api/notes/${pending.noteId}/meta`);
        if (!currentView(pending.noteId, epoch)) {
          pendingSave.value = undefined;
          return;
        }
        const enteringLarge = meta.editorMode !== 'full' && noteInfo.value?.editorMode === 'full';
        if (enteringLarge) await prepareLargeTransition(pending.content);
        noteInfo.value = meta;
        if (meta.editorMode === 'full') {
          if (pending.revisionId) {
            const document = await api<NoteDocument>(`/api/notes/${pending.noteId}`);
            if (!currentView(pending.noteId, epoch)) {
              pendingSave.value = undefined;
              return;
            }
            note.value = document;
            draft.value = note.value.content;
            savedContent.value = note.value.content;
            if(primaryDiagram.value)await diagramRef.value?.reload();
          } else {
            note.value.modifiedAt = op.result?.modifiedAt || note.value.modifiedAt;
            savedContent.value = pending.content;
          }
        } else {
          note.value.modifiedAt = meta.modifiedAt;
          draft.value = '';
          savedContent.value = '';
          await nextTick();
          if (!enteringLarge) await largeRef.value?.reload();
        }
      }
      pendingSave.value = undefined;
      editorTransfer.value = false;
      tell('保存结果已确认');
      return 'succeeded';
    }
    if (['failed', 'cancelled'].includes(op.status)) {
      pendingSave.value = undefined;
      tell('上次操作未完成，草稿已保留');
      return 'failed';
    }
    throw new Error('操作仍在处理，请稍后核对');
  } finally {
    editorTransfer.value = false;
    busy.value = false;
  }
}
let preparingSave: { noteId: string; epoch: number; promise: Promise<void> } | undefined;
function save(
  expected?: string,
  content?: string,
  revisionId?: string,
  retry?: NonNullable<typeof pendingSave.value>,
): Promise<void> {
  const target = note.value;
  if (
    expected !== undefined || content !== undefined || revisionId || retry || !target ||
    noteInfo.value?.editorMode !== 'full'
  ) return performSave(expected, content, revisionId, retry);
  const epoch = viewEpoch;
  if (preparingSave?.noteId === target.id && preparingSave.epoch === epoch)
    return preparingSave.promise;
  const promise: Promise<void> = Promise.resolve()
    .then(() => {
      if (alive && currentView(target.id, epoch))
        return performSave(expected, content, revisionId, retry);
    })
    .finally(() => {
      if (preparingSave?.promise === promise) preparingSave = undefined;
    });
  preparingSave = { noteId: target.id, epoch, promise };
  return promise;
}
async function performSave(
  expected?: string,
  content?: string,
  revisionId?: string,
  retry?: NonNullable<typeof pendingSave.value>,
) {
  if (!note.value || (busy.value && !retry) || (!retry&&content===undefined&&diagramSaveBusy.value) || props.serviceUnavailable) return;
  if(primaryDiagram.value&&!revisionId){await diagramRef.value?.save();return;}
  if(!retry && content === undefined && noteInfo.value?.editorMode === 'full'){
    const targetId=note.value.id,targetEpoch=viewEpoch;
    try{await editorRef.value?.flush();}catch(cause){if(alive&&currentView(targetId,targetEpoch))showError(cause);return;}
    if(!alive || !currentView(targetId,targetEpoch) || (busy.value && !retry))return;
  }
  if (
    noteInfo.value?.editorMode === 'full' &&
    !revisionId &&
    !dirty.value &&
    pendingSave.value?.noteId !== note.value.id
  )
    return;
  if (noteInfo.value?.editorMode !== 'full' && !revisionId && !retry) {
    await largeRef.value?.save();
    return;
  }
  if (!retry && pendingSave.value) {
    const pendingNoteId = pendingSave.value.noteId,
      targetId = note.value.id,
      epoch = viewEpoch;
    let outcome: Awaited<ReturnType<typeof checkSave>>;
    await run(async () => {
      outcome = await checkSave();
    });
    if (
      !currentView(targetId, epoch) ||
      (outcome !== 'failed' && !(outcome === 'succeeded' && pendingNoteId !== targetId))
    )
      return;
  }
  if(!retry&&!revisionId&&content===undefined){
    const id=note.value.id,epoch=viewEpoch,markdown=draft.value;
    try{
      const needs=await collectCurrentDiagramSaveNeeds(markdown,savedContent.value,id);
      if(!currentView(id,epoch)||draft.value!==markdown)return;
      if(needs.length){diagramSaveError.value='';diagramSaveContext.value={id,epoch,markdown,needs};return;}
    }catch(cause){showError(cause);return;}
  }
  busy.value = true;
  error.value = '';
  dialogError.value = '';
  const target = note.value,
    epoch = viewEpoch;
  const text = content ?? draft.value;
  try {
    const requestId = retry?.requestId || crypto.randomUUID();
    pendingSave.value = {
      noteId: target.id,
      requestId,
      content: text,
      expected: expected || target.modifiedAt,
      revisionId,
    };
    const localVersion = await localDrafts.flush();
    let n: any = revisionId
      ? await restoreHistory(api, target, revisionId, expected || target.modifiedAt, requestId)
      : await api<NoteDocument>(`/api/notes/${target.id}`, 'PUT', {
          content: text,
          expectedModifiedAt: expected || target.modifiedAt,
          requestId,
        });
    if (n?.kind === 'accepted') {
      let op = n.operation as FileOperation;
      while (['queued', 'running', 'committing'].includes(op.status)) {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (!currentView(target.id, epoch)) return;
        op = await api<FileOperation>(`/api/operations/${op.operationId}`);
      }
      if (op.status !== 'succeeded')
        throw new Error(
          op.status === 'needs_reconciliation'
            ? '保存结果需要核对，请保留草稿'
            : '历史恢复未完成，请保留草稿',
        );
      const meta = await api<NoteInfo>(`/api/notes/${target.id}/meta`);
      if (!currentView(target.id, epoch)) return;
      const enteringLarge = meta.editorMode !== 'full' && noteInfo.value?.editorMode === 'full';
      if (enteringLarge) await prepareLargeTransition(text);
      noteInfo.value = meta;
      n =
        meta.editorMode === 'full'
          ? await api<NoteDocument>(`/api/notes/${target.id}`)
          : { ...target, title: meta.title, modifiedAt: meta.modifiedAt, content: '' };
      await nextTick();
      if (!enteringLarge) await largeRef.value?.reload();
    }
    if (n.editorMode && currentView(target.id, epoch)) {
      const enteringLarge = n.editorMode !== 'full' && noteInfo.value?.editorMode === 'full';
      if (enteringLarge) await prepareLargeTransition(text);
      noteInfo.value = n;
      if (n.editorMode !== 'full') {
        n = { ...target, title: n.title, modifiedAt: n.modifiedAt, content: '' };
        draft.value = '';
        await nextTick();
        if (!enteringLarge) await largeRef.value?.reload();
      }
    }
    if (!currentView(target.id, epoch)) {
      await refresh();
      return;
    }
    pendingSave.value = undefined;
    note.value = n;
    savedContent.value = n.content;
    autoSaveBlocked.value = false;
    if (revisionId) draft.value = n.content;
    conflict.value = undefined;
    if (revisionId || draft.value === text) await localDrafts.clearSaved(target.id, localVersion);
    if(revisionId&&primaryDiagram.value)await diagramRef.value?.reload();
    tell(revisionId ? '历史版本已恢复' : '笔记已保存');
    await refresh();
  } catch (e) {
    if (
      e instanceof ApiError &&
      e.status >= 400 &&
      e.status < 500 &&
      !e.data.retryable &&
      !['OPERATION_OUTCOME_UNKNOWN', 'OPERATION_IN_PROGRESS'].includes(String(e.data.code))
    )
      pendingSave.value = undefined;
    if (!currentView(target.id, epoch)) return;
    if (
      e instanceof ApiError &&
      e.data.code === 'VERSION_CONFLICT' &&
      typeof e.data.currentModifiedAt === 'string'
    )
      conflict.value = {
        version: String(e.data.currentModifiedAt),
        opened: target.modifiedAt,
        content: text,
        revisionId,
      };
    else showError(e);
  } finally {
    editorTransfer.value = false;
    busy.value = false;
  }
}
function time(v: string) {
  try {
    return new Date(Number(BigInt(v) / 1000000n)).toLocaleString('zh-CN', {
      timeZone: 'Asia/Shanghai',
    });
  } catch {
    return v;
  }
}

const networkReady=ref(true);
function trackConnection(){networkReady.value=navigator.onLine!==false}
onMounted(()=>{
 trackConnection();
 window.addEventListener('online',trackConnection);
 window.addEventListener('offline',trackConnection);
});
onBeforeUnmount(()=>{
 window.removeEventListener('online',trackConnection);
 window.removeEventListener('offline',trackConnection);
});
watch(() => note.value?.id, () => { autoSaveBlocked.value = false; });
watch(conflict, value => { if (value) autoSaveBlocked.value = true; });
const canAutoSave = computed(() => !!editorPreferences.autoSaveSeconds && networkReady.value && !autoSaveBlocked.value &&
  panel.value === 'note' && noteInfo.value?.editorMode === 'full' && !primaryDiagram.value &&
  draft.value !== savedContent.value && !editorComposing.value && !noteOpening.value &&
  !busy.value && !pendingSave.value && !conflict.value && !error.value && !dialogError.value &&
  !draftLoading.value && !recoveryDraft.value && !leaveOpen.value && !revisionsOpen.value &&
  !diagramSaveContext.value && !props.serviceUnavailable && !signingOut);
const mergeTarget = ref<NoteDocument>();
watch(conflict, () => { mergeTarget.value = undefined; });
async function compareConflict() {
  const original = conflict.value, id=note.value?.id;
  if (!id || !original) return;
  await run(async () => {
    const remote = await api<NoteDocument>('/api/notes/'+id);
    if (original !== conflict.value || id !== note.value?.id) return;
    original.version = remote.modifiedAt;
    mergeTarget.value = remote;
  });
}
async function applyMerge(text:string) {
  const remote = mergeTarget.value;
  if (!remote || remote.id !== note.value?.id || remote.modifiedAt !== conflict.value?.version || busy.value) return;
  draft.value = text;
  if (text === savedContent.value) {
    // Even reverting to the initial content must check the new server version.
    savedContent.value = remote.content;
    note.value = remote;
  }
  if (text === savedContent.value) { conflict.value = undefined; return; }
  await save(remote.modifiedAt, text);
}
async function confirmConflict() {
  const c = conflict.value;
  if (c) await save(c.version, c.content, c.revisionId);
}
async function viewLatest() {
  const id = note.value!.id,
    epoch = viewEpoch;
  await run(async () => {
    const n = await api<NoteDocument>(`/api/notes/${id}`);
    if (!currentView(id, epoch)) return;
    latest.value = n.content;
    latestOpen.value = true;
  });
}
const shareBusy = ref(false);
const shareHasDiagram = ref(false);
const shareOpen = ref(false),
  share = ref<ShareStatus>({ enabled: false, state: 'private', permission: 'view', expiresAt: null, editSupported: false });
const shareContext = ref<{ id: string; epoch: number; title: string }>();
const currentShareView = (id: string, epoch: number) =>
  (note.value?.id || noteInfo.value?.id) === id && viewEpoch === epoch;
watch(() => note.value?.id || noteInfo.value?.id, () => { shareOpen.value = false; });
async function manageShare() {
  const id = note.value?.id || noteInfo.value?.id;
  if (shareBusy.value || !id) return;
  const epoch = viewEpoch, title = note.value?.title || noteInfo.value?.title || '分享笔记';
  shareBusy.value = true;
  error.value = '';
  dialogError.value = '';
  try {
    const response = await api<ShareStatus>(`/api/notes/${id}/share`);
    if (!currentShareView(id, epoch)) return;
    share.value = response;
    const original = savedContent.value || note.value?.content || '';
    shareHasDiagram.value = !!primaryDiagram.value || (/[~`]{3}/.test(original) &&
      md.parse(original, {}).some(token => token.type === 'fence' && isDiagramKind(token.info.trim())));
    shareContext.value = { id, epoch, title };
    shareOpen.value = true;
  } catch (cause) {
    if (currentShareView(id, epoch)) showError(cause);
  } finally { shareBusy.value = false; }
}
async function shareAction(action: 'create' | 'reset' | 'revoke', options?: ShareOptions) {
  const target = shareContext.value;
  if (shareBusy.value || !target) return;
  if (!currentShareView(target.id, target.epoch)) { shareOpen.value = false; return; }
  shareBusy.value = true;
  error.value = '';
  dialogError.value = '';
  const wasEnabled = share.value.enabled;
  try {
    const base = `/api/notes/${target.id}/share`;
    const response = await api<ShareStatus>(
      base + (action === 'reset' ? '/reset' : ''),
      action === 'revoke' ? 'DELETE' : 'POST',
      action === 'revoke' ? undefined : options,
    );
    if (!currentShareView(target.id, target.epoch)) return;
    share.value = response;
    if (note.value?.id === target.id) note.value.shared = response.enabled;
    if (noteInfo.value?.id === target.id) noteInfo.value.shared = response.enabled;
    tell(action === 'revoke' ? '分享已取消' : action === 'reset' ? '旧链接已失效' : wasEnabled ? '分享设置已保存' : '分享链接已生成');
  } catch (cause) {
    if (currentShareView(target.id, target.epoch)) showError(cause);
  } finally { shareBusy.value = false; }
}
const createBusy = ref(false),
  inboxBusy = ref(false);
const createOpen = ref(false),
  createKind = ref<'note' | 'folder' | 'whiteboard' | 'mindmap' | 'flowchart'>('note'),
  newName = ref(''),
  newFolder = ref('');
const tpl=reactive(useNoteTemplates(draftScope,flat,newName,newFolder));
watch(createOpen,open=>{if(!open)tpl.clearPreview()});
function chooseTemplate(value:string){
  tpl.choose(value as TemplateKey,!folder.value);
  dialogError.value='';
}
function openTemplate(type:TemplateKey){
  createMenuOpen.value=false;
  create('note');
  if(createOpen.value)tpl.choose(type,true);
}
const ruleManager = ref(false), rulePeriod = ref<Period>('daily'), ruleDirectory = ref(''), ruleError=ref('');
function managePeriod(period:Period='daily') {
  createMenuOpen.value=false;
  rulePeriod.value = period;
  ruleDirectory.value = tpl.rules[period] || (createOpen.value ? newFolder.value : '') ||
    ['50-Journal','00-Inbox'].find(path => folders.value.some(f => f.value === path)) || '';
  ruleError.value='';
  ruleManager.value=true;
}
function savePeriod(enable:boolean){
  try {
    tpl.setAuto(rulePeriod.value,enable ? ruleDirectory.value : undefined);
    ruleError.value='';
  } catch { ruleError.value='浏览器存储不可用，无法更改周期设置。'; }
}
const rootFolderPurposes = [
  { value: '00-Inbox', label: '收集箱 · 临时想法和待整理资料' },
  { value: '10-Projects', label: '项目 · 正在推进的任务' },
  { value: '20-Areas', label: '领域 · 长期关注与日常事务' },
  { value: '30-Knowledge', label: '知识 · 主题笔记和学习整理' },
  { value: '40-Resources', label: '资料 · 阅读参考和导入文件' },
  { value: '50-Journal', label: '日记 · 日常记录和复盘' },
  { value: '90-Archive', label: '归档 · 已完成或暂存的旧资料' },
  { value: '99-System', label: '系统 · 知识库说明和维护资料' },
];
const inboxAvailable = computed(() =>
  flat.value.some((entry) => entry.type === 'folder' && entry.path === '00-Inbox'),
);
const rootNoteNeedsFolder = computed(
  () =>
    !newFolder.value && (['whiteboard','mindmap','flowchart'].includes(createKind.value) ||
    (createKind.value === 'note' && (newName.value.endsWith('.md') ? newName.value : newName.value + '.md') !== 'README.md')),
);
const rootFolderNeedsPurpose = computed(
  () =>
    createKind.value === 'folder' &&
    !newFolder.value &&
    !rootFolderPurposes.some((purpose) => purpose.value === newName.value),
);
let createRequestId = crypto.randomUUID();
function create(kind: 'note' | 'folder' | 'whiteboard' | 'mindmap' | 'flowchart', parent?: string, intent = navigationIntent) {
  if (!currentIntent(intent) || !treeLoaded.value || !draftIdentityReady.value) return;
  dialogError.value = '';
  if(draftScope.value)unfinishedCreation.value=pendingCreation(draftScope.value);
  createRequestId = crypto.randomUUID();
  tpl.reset();
  createKind.value = kind;
  newFolder.value =
    parent ??
    (folder.value || (folders.value.some((x) => x.value === '00-Inbox') ? '00-Inbox' : ''));
  newName.value = kind === 'note' && !newFolder.value ? 'README.md' : '';
  createOpen.value = true;
}
function currentCreationScope(scope: NonNullable<typeof draftScope.value>) {
  return draftScope.value?.ownerId === scope.ownerId && draftScope.value?.knowledgeId === scope.knowledgeId;
}
function requireCurrentCreation(scope: NonNullable<typeof draftScope.value>, target: PendingCreation) {
  const current = pendingCreation(scope);
  // The coordinator can clear a published intent before its final note read
  // succeeds. Permit that frozen-target reconciliation; reject replacements.
  if (current && (
    (['requestId', 'path', 'type', 'title'] as const).some(key => current[key] !== target[key]) ||
    (['intentId', 'noteId'] as const).some(key => target[key] !== undefined && current[key] !== target[key])
  )) throw Error('未完成图形已变化，请重新打开创建窗口核对');
  // Reserve can allocate IDs after an earlier response loss. Complete only the
  // same frozen target; an already-known ID may never change or disappear.
  return current ? { ...target, intentId: current.intentId, noteId: current.noteId } : target;
}
async function resumeCreation() {
  const scope = draftScope.value, held = unfinishedCreation.value;
  if (!scope || !held || createBusy.value || inboxBusy.value) return;
  let target = { ...held };
  const formRequestId = createRequestId, intent = navigationIntent;
  createBusy.value = true;
  dialogError.value = '';
  try {
    target = requireCurrentCreation(scope, target);
    unfinishedCreation.value = target;
    const n = await createPrimaryDocument(scope, target);
    if (!currentCreationScope(scope)) return;
    if (unfinishedCreation.value?.requestId === target.requestId) unfinishedCreation.value = undefined;
    if (createRequestId !== formRequestId || !currentIntent(intent)) return;
    createOpen.value = false;
    await refresh();
    if (currentCreationScope(scope) && currentIntent(intent)) await openNote(n.id, undefined, true, false, intent);
  } catch (e) {
    if (currentCreationScope(scope) && createRequestId === formRequestId && currentIntent(intent)) {
      try { unfinishedCreation.value = requireCurrentCreation(scope, target); }
      catch { /* A replacement must not become the next recovery target. */ }
      showError(e);
    }
  } finally {
    createBusy.value = false;
  }
}
async function cancelUnfinishedCreation() {
  const scope = draftScope.value, held = unfinishedCreation.value;
  if (!scope || !held || createBusy.value || inboxBusy.value) return;
  let target = { ...held };
  createBusy.value = true;
  dialogError.value = '';
  try {
    target = requireCurrentCreation(scope, target);
    unfinishedCreation.value = target;
    await cancelCreation(scope);
    if (currentCreationScope(scope) && unfinishedCreation.value?.requestId === target.requestId) unfinishedCreation.value = undefined;
  } catch (e) {
    if (currentCreationScope(scope) && unfinishedCreation.value?.requestId === target.requestId) {
      try { unfinishedCreation.value = requireCurrentCreation(scope, target); }
      catch { /* Keep the held offer when current storage belongs elsewhere. */ }
      showError(e);
    }
  } finally {
    createBusy.value = false;
  }
}
async function prepareInbox() {
  if (inboxBusy.value || createBusy.value || quickBusy.value) return;
  inboxBusy.value = true;
  dialogError.value = '';
  try {
    let failure: unknown;
    if (!inboxAvailable.value) {
      try {
        await api('/api/folders', 'POST', { parent: '', name: '00-Inbox' });
      } catch (cause) {
        failure = cause;
      }
    }
    await refresh();
    if (!inboxAvailable.value) throw failure || new Error('Inbox is not available');
    newFolder.value = '00-Inbox';
    createRequestId = crypto.randomUUID();
  } catch {
    dialogError.value = '暂时无法准备收集箱，请重试。文件名已保留。';
  } finally {
    inboxBusy.value = false;
  }
}
async function submitCreate() {
  if (
    createBusy.value ||
    tpl.previewBusy ||
    inboxBusy.value ||
    !newName.value.trim() ||
    rootNoteNeedsFolder.value ||
    rootFolderNeedsPurpose.value
  )
    return;
  createBusy.value = true;
  const intent = navigationIntent;
  try {
    await run(async () => {
      if(createKind.value==='note' && tpl.existing){
        const entry=tpl.existing;
        createOpen.value=false;
        await select(entry);
        return;
      }
      if (createKind.value === 'folder') {
        await api('/api/folders', 'POST', { parent: newFolder.value, name: newName.value });
        await refresh();
        createOpen.value = false;
        tell('文件夹已创建');
      } else {
        await guard(async () => {
          const name = newName.value.endsWith('.md') ? newName.value : newName.value + '.md';
          const epoch = viewEpoch;
          let n: NoteDocument;
          try {
            const content=createKind.value==='note'?await tpl.content():'';
            if(!currentIntent(intent)||viewEpoch!==epoch)return;
            n = createKind.value !== 'note' ? await createPrimaryDocument(draftScope.value!,{path:(newFolder.value?newFolder.value+'/':'')+name,type:createKind.value as 'whiteboard'|'mindmap'|'flowchart',title:newName.value.replace(/\.md$/,''),requestId:createRequestId}) : await api<NoteDocument>('/api/notes', 'POST', {
              folderPath: newFolder.value,
              fileName: name,
              content,
              requestId: createRequestId,
            });
          } catch (e) {
            if(draftScope.value)unfinishedCreation.value=pendingCreation(draftScope.value);
            if (createKind.value==='note' && e instanceof ApiError && e.status >= 400 && e.status < 500)
              createRequestId = crypto.randomUUID();
            throw e;
          }
          createOpen.value = false;
          await refresh();
          if (!currentIntent(intent)) {
            tell('笔记已创建，可在目录中打开');
            return;
          }
          await openNote(n.id, undefined, true, false, intent);
        }, intent);
      }
    });
  } finally {
    createBusy.value = false;
  }
}
const panel = ref<'empty' | 'folder' | 'note' | 'office' | 'trash' | 'settings' | 'apps' | 'collection'>('empty'),
  revisionsOpen = ref(false),
  deleteOpen = ref(false);
watch(() => panel.value === 'apps' && appsApp.value === 'assistant', active => {
  if (!active) assistantLaunch.value = undefined;
});

watch([panel, appsApp, () => appsLocation.value.tool], ([active]) => {
  if (active === 'apps' && mainRef.value) mainRef.value.scrollTop=0;
}, {flush:'post'});
watch([canAutoSave, draft, () => note.value?.id, () => editorPreferences.autoSaveSeconds],
  ([enabled, content, id, seconds], _, cleanup) => {
    if (!enabled || !id || !seconds) return;
    const epoch = viewEpoch;
    const timer = setTimeout(async () => {
      if (!alive || !currentView(id,epoch) || !canAutoSave.value || draft.value !== content || navigator.onLine===false) return;
      await save();
      if (currentView(id,epoch) && (error.value || dialogError.value || conflict.value)) autoSaveBlocked.value = true;
    }, seconds * 1000);
    cleanup(() => clearTimeout(timer));
  });
watch([()=>note.value?.id,panel],()=>{linkedTasks.value=false;referenceOpen.value=false;});
watch(()=>note.value?.id,()=>{referenceMounted.value=false;});
watch(aiOpen,v=>{if(v)referenceOpen.value=false;});
const taskPinKey=computed(()=>draftScope.value&&note.value&&'dooknow.note-tasks:'+JSON.stringify([draftScope.value.ownerId,draftScope.value.knowledgeId,note.value.id]));
const recentVisits=ref<string[]>([]);
const visitKey=computed(()=>draftScope.value&&'dooknow.visits:'+JSON.stringify([draftScope.value.ownerId,draftScope.value.knowledgeId]));
watch(visitKey,key=>{
  recentVisits.value=[];
  if(!key)return;
  try{
    const stored=JSON.parse(localStorage.getItem(key)||'[]');
    if(Array.isArray(stored))recentVisits.value=stored.filter((id:unknown)=>typeof id==='string').slice(0,30);
  }catch{/* use the session list */}
},{immediate:true});
watch([visitKey,()=>panel.value==='note'?note.value?.id&&'note:'+note.value.id:
  panel.value==='office'?activeOffice.value&&'file:'+activeOffice.value.id:
  panel.value==='apps'&&appsApp.value==='to-doo'&&toDooSelection.value.task?'task:'+toDooSelection.value.task:undefined],([key,id])=>{
  if(!key||!id)return;
  recentVisits.value=[id,...recentVisits.value.filter(v=>v!==id)].slice(0,30);
  try{localStorage.setItem(key,JSON.stringify(recentVisits.value))}catch{/* use the session list */}
});
const tasksPinned=ref(false);
watch(taskPinKey,key=>{
  try{tasksPinned.value=!!key&&localStorage.getItem(key)==='1'}
  catch{tasksPinned.value=false}
},{immediate:true});
function toggleTaskPin(){
  const key=taskPinKey.value;
  if(!key)return;
  tasksPinned.value=!tasksPinned.value;
  linkedTasks.value=false;
  try{if(tasksPinned.value)localStorage.setItem(key,'1');else localStorage.removeItem(key)}
  catch{tell('浏览器存储不可用，固定设置仅本次生效')}
}
const deleteTarget = ref<NoteDocument>();
const folderDeleteTarget = ref<{ path: string; requestId: string }>();
const folderDeleteBusy = ref(false),
  folderDeleteUncertain = ref(false);
async function removeFolder() {
  const target = folderDeleteTarget.value;
  if (!target || folderDeleteBusy.value) return;
  folderDeleteBusy.value = true;
  dialogError.value = '';
  try {
    await api('/api/folders', 'DELETE', target);
    folderDeleteTarget.value = undefined;
    folderDeleteUncertain.value = false;
    const contains = (path: string) => path === target.path || path.startsWith(target.path + '/');
    if (noteOpening.value || (note.value && contains(note.value.relativePath))) {
      viewEpoch++;
      noteOpening.value = false;
    }
    if (note.value && contains(note.value.relativePath)) {
      note.value = undefined;
      noteInfo.value = undefined;
      draft.value = savedContent.value = '';
      largeDirty.value = false;
      returnRoute = {};
    }
    if (contains(folder.value)) folder.value = target.path.split('/').slice(0, -1).join('/');
    if (contains(selected.value)) selected.value = folder.value;
    if ((panel.value !== 'office' || (activeOffice.value?.relativePath && contains(activeOffice.value.relativePath))) && !['settings', 'trash', 'apps'].includes(panel.value) && !note.value) {
      panel.value = folder.value ? 'folder' : 'empty';
      navigation.commit(folder.value ? { folder: folder.value } : {});
    }
    tell('文件夹已移入回收站');
    await refresh();
  } catch (cause) {
    if (folderDeleteTarget.value) {
      folderDeleteUncertain.value =
        !(cause instanceof ApiError) ||
        cause.status === 0 ||
        cause.status >= 500 ||
        ['OPERATION_OUTCOME_UNKNOWN', 'RECOVERY_REQUIRED'].includes(String(cause.data.code));
      if (!folderDeleteUncertain.value) target.requestId = crypto.randomUUID();
    }
    showError(cause);
  } finally {
    folderDeleteBusy.value = false;
  }
}
function confirmDelete() {
  if (!note.value) return;
  deleteTarget.value = { ...note.value };
  dialogError.value = '';
  deleteOpen.value = true;
}
function history() {
  if (!note.value) return;
  dialogError.value = '';
  revisionsOpen.value = true;
}
async function restoreRevision(r: { id: string }) {
  if (!note.value) return;
  const id = note.value.id, epoch = viewEpoch;
  await guard(async () => {
    if (!currentView(id, epoch)) return;
    await save(note.value!.modifiedAt, undefined, r.id);
    if (!conflict.value && !dialogError.value && !error.value) revisionsOpen.value = false;
  });
}
async function openApps(syncUrl = true, intent = ++navigationIntent) {
  await run(async () => {
    if (panel.value !== 'apps' && await retainNoteContext(intent) === false) return;
    if (!currentIntent(intent)) return;
    rememberAppReturnRoute();
    panel.value = 'apps';
    drawer.value = false;
    if (syncUrl) navigation.commit({ view: 'apps', ...(appsApp.value ? { app: appsApp.value, appSection: appsSection.value, ...(appsApp.value === 'to-doo' ? toDooSelection.value : {}) } : {}) });
  });
}
function openNavigationTools(fromBookmark = false) {
  drawer.value = false;
  navigationToolsOpen.value = compactSidebar.value && !fromBookmark ? 'settings' : 'more';
}
function openReminderTarget(card?: ToDooReminderCard) {
  return goApp({
    app:'to-doo', appSection:card?.section || 'notifications',
    ...(card ? toDooReminderSelection({ ...card, sourceId: card.event.sourceId }) : {}),
  });
}
function consumeReminderLink() {
  const route = navigation.currentRoute();
  if (!route.reminder) return;
  delete route.reminder;
  navigation.commit(route, true);
}
function toggleAppPin(id: WorkspaceAppId) {
  const pinned = !pinnedApps.value.includes(id);
  const persisted = setAppPinned(id, pinned);
  tell((pinned ? '已加入左侧菜单' : '已从左侧菜单移除') + (persisted ? '' : '；当前浏览器无法保存，刷新后可能丢失'));
}
function changeFavorite(id?: WorkspaceAppId) {
  const saved = setMobileFavorite(id);
  tell((id ? '已更新底栏常用入口' : '已恢复底栏默认顺序') + (saved ? '' : '，仅本次有效'));
}
function openAppShortcut(id: WorkspaceAppId) {
  return goApp(appNavigationMemory.recall(id) || appHome(id));
}
async function openTrash(syncUrl = true, intent = ++navigationIntent) {
  await run(async () => {
    if (await retainNoteContext(intent) === false) return;
    if (!currentIntent(intent)) return;
    panel.value = 'trash';
    drawer.value = false;
    if (syncUrl) navigation.commit({ view: 'trash' });
  });
}
async function retainNoteContext(intent = navigationIntent) {
  if (!allowSettingsLeave(intent) || !allowAnnotationLeave() || !allowOfficeLeave(intent)) return false;
  if (historyWriteLocked.value) return false;
  if (panel.value === 'apps' && !await confirmAppLeave(intent)) return false;
  if(noteInfo.value?.editorMode === 'full') await editorRef.value?.flush();
  await localDrafts.flush();
  if (!currentIntent(intent)) return;
  if (!['settings', 'trash', 'apps', 'collection'].includes(panel.value)) {
    const route = navigation.currentRoute();
    // A directly opened utility page must not become its own return destination.
    if (!route.view) returnRoute = route;
  }
  // Keep in-flight saves attached to the retained editor; only cancel a pending note open.
  if (noteOpening.value) viewEpoch++;
  noteOpening.value = false;
}
const pendingDelete = ref<{ noteId: string; expectedModifiedAt: string; requestId: string }>();
async function finishDelete(id: string, epoch: number) {
  pendingDelete.value = undefined;
  deleteOpen.value = false;
  if (currentView(id, epoch)) {
    viewEpoch++;
    note.value = undefined;
    draft.value = '';
    savedContent.value = '';
    panel.value = folder.value ? 'folder' : 'empty';
    navigation.commit(folder.value ? { folder: folder.value } : {});
  }
  await refresh();
  tell('已移入回收站');
}
async function checkDelete() {
  const pending = pendingDelete.value;
  if (!pending) return;
  const epoch = viewEpoch;
  let op: { status: string };
  try {
    op = await api(`/api/operations?requestId=${encodeURIComponent(pending.requestId)}`);
  } catch (e) {
    if (!(e instanceof ApiError) || e.data.code !== 'OPERATION_NOT_FOUND') throw e;
    // The original request may not have reached the server: retry its immutable payload.
    await api(`/api/notes/${pending.noteId}`, 'DELETE', pending);
    await finishDelete(pending.noteId, epoch);
    return;
  }
  if (op.status === 'succeeded') return finishDelete(pending.noteId, epoch);
  if (['failed', 'cancelled'].includes(op.status)) {
    pendingDelete.value = undefined;
    throw new Error('删除未完成，原笔记保留；请重新读取后再确认');
  }
  throw new Error('删除结果待核对，请保留原请求标识');
}
async function removeNote() {
  await run(async () => {
    if (pendingDelete.value) return checkDelete();
    const target = deleteTarget.value,
      epoch = viewEpoch;
    if (!target) return;
    const pending = {
      noteId: target.id,
      expectedModifiedAt: target.modifiedAt,
      requestId: crypto.randomUUID(),
    };
    pendingDelete.value = pending;
    try {
      await api(`/api/notes/${target.id}`, 'DELETE', pending);
      await finishDelete(target.id, epoch);
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !e.data.retryable) {
        pendingDelete.value = undefined;
        deleteOpen.value = false;
      }
      if (e instanceof ApiError && e.data.code === 'VERSION_CONFLICT')
        throw new Error('笔记已更新，删除被拒绝。请重新打开笔记后再确认');
      throw e;
    }
  });
}
const activeSetting = ref<SettingsSection>('editor');
watch(
  [panel, activeSetting],
  () => {
    if (mainRef.value) mainRef.value.scrollTop = 0;
  },
  { flush: 'post' },
);
function rememberedSetting(): SettingsSection {
  try {
    return normalizeSettingsSection(sessionStorage.getItem('dooknow.lastSettings') || undefined);
  } catch {
    return 'editor';
  }
}
function selectLibraryTab(tab: LibraryTab) {
  libraryTab.value = tab;
  navigation.commit({ view: 'settings', section: 'library', libraryTab: tab });
  if (mainRef.value) mainRef.value.scrollTop = 0;
}
function scrollSetting(section: SettingsSection, syncUrl = true, tab?: LibraryTab) {
  const changedSection = activeSetting.value !== section;
  const restoreMainFocus = compactSidebar.value && !!sidebarRef.value?.contains(document.activeElement);
  activeSetting.value = section;
  libraryTab.value = tab || (changedSection ? 'files' : libraryTab.value);
  try {
    sessionStorage.setItem('dooknow.lastSettings', section);
  } catch {}
  if (syncUrl && panel.value === 'settings') navigation.commit({ view: 'settings', section, libraryTab: libraryTab.value });
  drawer.value = false;
  if (changedSection || restoreMainFocus) void nextTick(() => {
    if (panel.value !== 'settings' || activeSetting.value !== section || !mainRef.value) return;
    if (changedSection) mainRef.value.scrollTop = 0;
    if (restoreMainFocus) mainRef.value.focus({ preventScroll: true });
  });
}
async function settings(section?: string, syncUrl = true, intent = ++navigationIntent, tab?: LibraryTab) {
  if (!currentIntent(intent)) return;
  const target = section ? normalizeSettingsSection(section) : rememberedSetting();
  if (panel.value === 'settings') {
    if (activeSetting.value !== target && !allowSettingsLeave(intent)) return false;
    scrollSetting(target, syncUrl, tab);
    return;
  }
  await run(async () => {
    if (await retainNoteContext(intent) === false) return;
    if (!currentIntent(intent)) return;
    const returningFromMedia = mediaOrigin.value?.section === 'library' && target === 'library';
    if (!returningFromMedia)
      settingsOrigin.value = panel.value === 'apps' ? navigation.currentRoute() : undefined;
    panel.value = 'settings';
    drawer.value = false;
    scrollSetting(target, syncUrl, tab || 'files');
  });
}
async function openConflict(id?:string){
  conflictId.value=id;
  await settings('status');
}
async function returnSettings(){
 const destination=settingsOrigin.value;
 if(destination?.view==='apps')await backFromSettings(++navigationIntent,destination);
 else await backFromSettings();
}
watch(panel,active=>{if(active!=='settings')conflictId.value=undefined;});
async function backFromSettings(intent = ++navigationIntent, destination: WorkspaceRoute = returnRoute) {
  if (historyWriteLocked.value) return;
  if (panel.value === 'apps' && !await confirmAppLeave(intent)) return;
  if (!currentIntent(intent)) return;
  if (!allowSettingsLeave(intent)) return;
  if (destination.note && note.value?.id === destination.note) {
    if (!await initializeDrafts() || !currentIntent(intent)) return;
    panel.value = 'note';
    drawer.value = false;
    navigation.commit(destination);
    return;
  }
  const applied = await applyRoute(destination, intent);
  if (applied !== false && currentIntent(intent)) navigation.commit(destination);
}
async function openNotes(intent = ++navigationIntent) {
  collection.value = 'notes';
  sidebarCollapsed.value = false;
  if (['settings', 'trash', 'apps', 'collection'].includes(panel.value)) await run(() => backFromSettings(intent));
}
watch(
  () => editorPreferences.lineNumbers,
  (value) => (showLineNumbers.value = value),
);
watch(showLineNumbers, (value) => {
  if (value !== editorPreferences.lineNumbers) setEditorPreferences({ lineNumbers: value });
});
watch(
  () => editorPreferences.mode,
  (value) => (mode.value = value),
);
async function logout() {
  if(!confirmOfflineLogout())return;
  const intent = ++navigationIntent;
  await run(() =>
    guard(async () => {
      signingOut = true;
      invalidateDraftIdentity();
      treeRefreshEpoch++;
      searchEpoch++;
      searchRequest?.abort();
      try {
        await localDrafts.logout();
        await api('/api/auth/sign-out', 'POST', {});
      } catch (cause) {
        signingOut = false;
        await initializeDrafts(true);
        throw cause;
      }
      if (!alive) return;
      viewEpoch++;
      resetCsrf();
      tree.value = [];
      note.value = undefined;
      draft.value = '';
      emit('logout');
    }, intent),
  );
}
const moveSuggestion=ref<string>();
async function showMove(expectedId = note.value?.id, suggestedFolder?:string) {
  await guard(async () => {
    if (!note.value || note.value.id !== expectedId)
      throw new Error('笔记已切换，请重新打开菜单后再整理。');
    moveTarget.value = { ...note.value };
    movingNoteFromList = false;
    moveSuggestion.value=suggestedFolder;
    moveOpen.value = true;
  });
}
async function moved(result: MoveNoteResult) {
  await run(async () => {
    const keepView = movingNoteFromList && note.value?.id !== result.id;
    recordRelocation(result.previousRelativePath, result.relativePath);
    await refresh();
    if (!keepView) await openNote(result.id);
    tell('笔记已整理，历史和分享链接保持关联');
  });
}
async function resolved(value: { noteId: string; operationId: string }) {
  if (pendingSave.value?.noteId === value.noteId) pendingSave.value = undefined;
  if (pendingDelete.value?.noteId === value.noteId) pendingDelete.value = undefined;
  await run(refresh);
  tell('磁盘版本已核对，原操作材料已保留');
}
let quickPending:
  | { folderPath: string; fileName: string; content: string; requestId: string }
  | undefined;
async function quickNote() {
  if (quickBusy.value) return;
  const intent = navigationIntent;
  await run(() =>
    guard(async () => {
      quickBusy.value = true;
      try {
        if (!flat.value.some((entry) => entry.type === 'folder' && entry.path === '00-Inbox')) {
          try {
            await api('/api/folders', 'POST', { parent: '', name: '00-Inbox' });
          } catch (cause) {
            await refresh();
            if (!flat.value.some((entry) => entry.path === '00-Inbox')) throw cause;
          }
        }
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        quickPending ||= {
          folderPath: '00-Inbox',
          fileName: `新的想法-${stamp}-${crypto.randomUUID().slice(0, 4)}.md`,
          content: '# 新的想法\n\n',
          requestId: crypto.randomUUID(),
        };
        const created = await api<NoteDocument>('/api/notes', 'POST', quickPending);
        quickPending = undefined;
        createOpen.value = false;
        await refresh();
        if (!currentIntent(intent)) { tell('笔记已创建，可在目录中打开'); return; }
        await openNote(created.id, undefined, true, false, intent);
        await nextTick();
        if (currentIntent(intent)) editorRef.value?.goToLine(3);
      } finally {
        quickBusy.value = false;
      }
    }, intent),
  );
}
async function imported(value: { id: string; relativePath: string }) {
  await run(refresh);
  tell('Markdown 已导入，可在目录中打开');
}
async function webCaptureSaved({ id }: Pick<NoteDocument, 'id'>) {
  const intent = webCaptureIntent;
  const quoteNote = incomingClip.value?.fromQuotes;
  webCaptureOpen.value = false; incomingClip.value=undefined;
  tell(quoteNote ? '摘录笔记已保存到收集箱' : '网页已保存到收集箱');
  await run(async () => {
    await refresh();
    if (currentIntent(intent)) await openNote(id);
  });
}
const browserMediaPersistence=ref<{noteId:string;epoch:number}>();
const browserMediaBusy=ref(false);
async function persistPortableBrowserMedia(){
 const target=browserMediaPersistence.value;if(!target||!currentView(target.noteId,target.epoch)||browserMediaBusy.value)return;
 browserMediaBusy.value=true;
 try{
   await editorRef.value?.flush();
   if(dirty.value)throw Error('请先保存当前正文，再保存临时媒体');
   const previous=savedContent.value;
   const next=await(await import('../diagrams/persist-browser-media')).persistBrowserMedia(target.noteId,previous);
   if(!currentView(target.noteId,target.epoch)||savedContent.value!==previous||dirty.value)throw Error('正文已变化，附件已保留，请核对后重试');
   if(!editorRef.value?.replaceMarkdown(next,previous))throw Error('编辑器已变化，请核对后重试');
   draft.value=next;await save(undefined,next);
   if(savedContent.value!==next)throw Error('媒体已上传，请先完成正文保存再导出');
   browserMediaPersistence.value=undefined;await exportPortableNote();
 }catch(cause){showError(cause);}finally{browserMediaBusy.value=false;}
}
async function exportPortableNote() {
  if (!note.value || downloading.value) return;
  const id = note.value.id, epoch = viewEpoch;
  downloading.value = true;
  try {
    await save();
    if (!currentView(id, epoch)) return;
    if (busy.value || dirty.value || pendingSave.value?.noteId === id)
      throw Error('请先完成保存或核对保存结果，再下载完整文档');
    await (await import('../diagrams/portable-download')).downloadPortableDocument(id);
    if (currentView(id, epoch)) tell('完整文档已下载');
  } catch (e) {
    if (!currentView(id, epoch)) return;
    if ((e as any)?.data?.code === 'PORTABLE_REQUIRES_PERSISTENCE')
      browserMediaPersistence.value = { noteId: id, epoch };
    else showError(e);
  } finally { downloading.value = false; }
}

async function downloadNote(
  target: Pick<NoteDocument, 'id' | 'relativePath'> | undefined = note.value,
) {
  if (!target || downloading.value) return;
  downloading.value = true;
  await run(async () => {
    try {
      const download = (snapshotId?: string) => fetch(
        `/api/notes/${target.id}/download` + (snapshotId ? '?' + new URLSearchParams({ snapshotId }) : ''),
        { cache: 'no-store', signal: AbortSignal.timeout(30000) },
      );
      let response = await download();
      if (response.status === 202) {
        let { operation } = await response.json() as { operation: FileOperation };
        const deadline = Date.now() + 30000;
        while (['queued', 'running', 'committing'].includes(operation.status) && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 500));
          operation = await api<FileOperation>(`/api/operations/${operation.operationId}`);
        }
        if (operation.status !== 'succeeded' || !operation.snapshotId) {
          const code = operation.error?.code;
          throw Error(code ? `文件准备失败（${code}）` : '文件暂未准备好，请稍后重新下载。');
        }
        response = await download(operation.snapshotId);
      }
      if (!response.ok || response.status === 202) {
        const data = await response.json().catch(() => ({ error: '下载失败，请稍后重试。' }));
        throw new ApiError(response.status, data);
      }
      const blob = await response.blob(),
        url = URL.createObjectURL(blob),
        link = document.createElement('a');
      link.href = url;
      link.download = target.relativePath.split('/').at(-1) || 'note.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      tell('已下载最新保存的 Markdown 原文');
    } finally {
      downloading.value = false;
    }
  });
}
const normalOutline = computed(() => {
  if (!note.value || noteInfo.value?.editorMode !== 'full') return [];
  const front=frontmatterRange(draft.value);
  const metadataLines=front?draft.value.slice(0,front.end).split('\n').length-1:0;
  return outlineFromTokens(md.parse(draft.value, {}),metadataLines);
});
const articleLine = ref(1);
let positionedPreview: { container: HTMLElement; top: number } | undefined;
const activeHeading = computed(() => {
  let line: number | undefined;
  for (const item of normalOutline.value) {
    if (item.line > articleLine.value) break;
    line = item.line;
  }
  return line ?? normalOutline.value[0]?.line;
});
watch(
  () => note.value?.id,
  () => {
    positionedPreview = undefined;
    articleLine.value = noteLine.value || 1;
  },
);
function trackPreview(event: Event) {
  const container = event.currentTarget as HTMLElement;
  if (positionedPreview?.container === container && Math.abs(positionedPreview.top - container.scrollTop) < 1)
    return;
  positionedPreview = undefined;
  const headings = container.querySelectorAll<HTMLElement>(
    ':is(h1,h2,h3,h4,h5,h6)[data-source-line]',
  );
  if (
    container.scrollTop > 0 &&
    container.scrollHeight - container.clientHeight - container.scrollTop <= 2
  ) {
    const last = Array.from(headings).at(-1);
    if (last) articleLine.value = Number(last.dataset.sourceLine);
    return;
  }
  const top = container.getBoundingClientRect().top + 40;
  let line = 1;
  for (const heading of headings) {
    if (heading.getBoundingClientRect().top > top) break;
    line = Number(heading.dataset.sourceLine);
  }
  articleLine.value = line;
}
async function goToHeading(line: number) {
  outlineOpen.value = false;
  noteLine.value = line;
  articleLine.value = line;
  const noteId = note.value?.id;
  const epoch = viewEpoch;
  if (noteId) navigation.commit({ note: noteId, line }, true);
  await nextTick();
  if (!noteId || !currentView(noteId, epoch) || noteLine.value !== line) return;
  if (mode.value !== 'preview') editorRef.value?.goToLine(line, 'start');
  const container = previewRef.value;
  const heading = container?.querySelector<HTMLElement>(`[data-source-line="${line}"]`);
  if (!container || !heading || mode.value === 'edit') return;
  container.scrollTop += heading.getBoundingClientRect().top - container.getBoundingClientRect().top;
  // The browser clamps jumps near the end. Preserve the clicked heading until
  // the reader moves away from the actual landing position.
  positionedPreview = { container, top: container.scrollTop };
}
let pendingPreviewLine: { noteId: string; epoch: number; line: number } | undefined;
async function revealLine(line: number, navigateEditor = true, matchQuery?: string) {
  const noteId = note.value?.id, epoch = viewEpoch;
  if (!noteId) return;
  // The host queues navigation while an async editor is loading. Schedule that
  // immediately; only the rendered preview needs an additional DOM update.
  if (navigateEditor) editorRef.value?.goToLine(line, 'center', matchQuery);
  await nextTick();
  if (!currentView(noteId, epoch)) return;
  if (mode.value === 'edit') {
    pendingPreviewLine = undefined;
    return;
  }
  if (!previewRef.value) {
    pendingPreviewLine = { noteId, epoch, line };
    return;
  }
  const container = previewRef.value;
  container
    .querySelectorAll('[data-search-hit]')
    .forEach((element) => element.removeAttribute('data-search-hit'));
  let target: HTMLElement | undefined;
  for (const element of container.querySelectorAll<HTMLElement>('[data-source-line]')) {
    const sourceLine = Number(element.dataset.sourceLine);
    if (sourceLine <= line && (!target || sourceLine >= Number(target.dataset.sourceLine)))
      target = element;
  }
  if (target) {
    pendingPreviewLine = undefined;
    target.setAttribute('data-search-hit', 'true');
    // Scroll only the article pane so split view and the sidebar stay in place.
    const targetBounds = target.getBoundingClientRect(), bounds = container.getBoundingClientRect();
    container.scrollTop +=
      (targetBounds.top + targetBounds.bottom) / 2 - (bounds.top + container.clientHeight / 2);
  } else pendingPreviewLine = { noteId, epoch, line };
}
watch([previewRef, preview], () => {
  const pending = pendingPreviewLine;
  if (!pending) return;
  if (!currentView(pending.noteId, pending.epoch)) pendingPreviewLine = undefined;
  else void revealLine(pending.line, false);
}, { flush: 'post' });
watch(mode, async () => {
  await nextTick();
  if (noteLine.value && noteInfo.value?.editorMode === 'full') revealLine(noteLine.value, false);
});
const uploadInput = ref<HTMLInputElement>();
type UploadRequest = {
  noteId: string;
  generation: number;
  target?: AssetTarget;
  replacement?: ImageReplacementTarget;
  requestId?: string;
};
type PendingAsset = { noteId: string; markdown: string; name: string };
let uploadRequest: UploadRequest | undefined;
const uploadBusy = ref(false), uploadPreparing = ref(false), uploadName = ref('');
const uploadFailure = ref<{ file: File; request: UploadRequest; message: string }>();
const pendingAsset = ref<PendingAsset>();
async function prepareUpload(replacement?: ImageReplacementTarget) {
  if (uploadBusy.value || uploadPreparing.value || !note.value) return;
  uploadPreparing.value = true;
  const id = note.value.id, epoch = viewEpoch;
  try {
    const snapshot = await editorRef.value?.flush();
    if (!currentView(id, epoch)) return;
    uploadRequest = {
      noteId: id,
      generation: epoch,
      target: snapshot ? captureAssetTarget(snapshot) : undefined,
      replacement: replacement ? { ...replacement } : undefined,
    };
    // Keep file filtering in sync before opening the native picker.
    if (uploadInput.value) uploadInput.value.multiple = !replacement;
    if (uploadInput.value)
      uploadInput.value.accept = replacement
        ? 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml'
        : attachmentAccept;
    uploadInput.value?.click();
  } catch (cause) {
    showError(cause);
  } finally {
    uploadPreparing.value = false;
  }
}
function prepareImageReplacement(target: ImageReplacementTarget) {
  return prepareUpload(target);
}
async function insertPendingAsset() {
  const asset = pendingAsset.value;
  if (!asset || asset.noteId !== note.value?.id) return;
  const id = note.value.id, epoch = viewEpoch;
  try {
    await editorRef.value?.flush();
    if (currentView(id, epoch) && editorRef.value?.insertAsset(asset.markdown))
      pendingAsset.value = undefined;
  } catch (cause) {
    showError(cause);
  }
}
async function upload(event: Event) {
  const input = event.target as HTMLInputElement, file = input.files?.[0];
  if (!file) return;
  const request = uploadRequest;
  uploadRequest = undefined;
  try {
    if (!request) { tell('插入位置已变化，请重新选择附件'); return; }
    const files=Array.from(input.files||[]);
    if(files.length>1&&!request.replacement)await uploadFiles(files,request);else await uploadFile(file, request);
  } finally {
    input.value = '';
  }
}
async function uploadPastedFile(file: File) {
  if (uploadBusy.value || uploadPreparing.value) return;
  const id = note.value?.id, epoch = viewEpoch;
  try {
    const snapshot = await editorRef.value?.flush();
    if (!id || !currentView(id, epoch)) {
      tell('笔记已切换，请在目标笔记重新粘贴附件');
      return;
    }
    await uploadFile(file, {
      noteId: id,
      generation: epoch,
      target: snapshot ? captureAssetTarget(snapshot) : undefined,
    });
  } catch (cause) {
    showError(cause);
  }
}
type QueuedAttachment={file:File;request:UploadRequest;inserted:boolean};
type UploadedAttachment={id:string;markdownPath:string;mime:string;relativePath:string;markdown:string};
const batchTick=ref(0);
let batchContext:UploadRequest|undefined;
const uploadQueue=createUploadQueue<QueuedAttachment,UploadedAttachment>(async(item)=>{
  const data=new FormData();data.append('file',item.data.file);
  const asset=await api(`/api/notes/${item.data.request.noteId}/assets`,'POST',data,{uploadRequestId:item.requestId});
  const label=item.data.file.name.replace(/[\\[\]]/g,'\\$&');
  return {...asset,markdown:`${/^image\//.test(asset.mime)?'![':'['}${label}](${asset.markdownPath})`};
},()=>{batchTick.value++;});
const batchItems=computed(()=>{batchTick.value;return [...uploadQueue.items];});
async function runUploadQueue(){
  uploadBusy.value=true;
  try{await uploadQueue.run();if(uploadQueue.items.every(item=>['succeeded','cancelled'].includes(item.state)))await insertBatch(false);}
  finally{uploadBusy.value=false;uploadName.value='';}
}
async function uploadFiles(files:File[],request?:UploadRequest){
  if(!files.length||uploadBusy.value||uploadPreparing.value||!note.value)return;
  if(files.length===1&&!request){await uploadPastedFile(files[0]);return;}
  try{
    if(batchItems.value.some(item=>!item.data.inserted&&item.state!=='cancelled')){tell('请先处理上一批附件，再添加新附件');return;}
    const id=note.value.id,epoch=viewEpoch,snapshot=await editorRef.value?.flush();
    if(!snapshot||!currentView(id,epoch))return;
    batchContext=request||{noteId:id,generation:epoch,target:captureAssetTarget(snapshot)};
    uploadQueue.items.splice(0);
    uploadQueue.add(files.map(file=>({file,request:batchContext!,inserted:false})));
    uploadName.value=files.map(file=>file.name).join('、');
    await runUploadQueue();
  }catch(cause){showError(cause);}
}
async function insertBatch(explicit=true){
  const context=batchContext;
  const completed=uploadQueue.items.filter(item=>item.state==='succeeded'&&!item.data.inserted);
  if(!context||!completed.length||note.value?.id!==context.noteId)return;
  const id=note.value.id,epoch=viewEpoch;
  const attachments=await api(`/api/notes/${id}/assets`);
  if(!currentView(id,epoch))return;
  const current=await editorRef.value?.flush();
  if(!current||!currentView(id,epoch))return;
  assets.value=attachments;
  const target=explicit?current.selection:context.target&&resolveAssetTarget(context.target,current);
  if(!target){tell('附件已上传，请选择位置后插入');return;}
  if(!editorRef.value?.insertAsset(completed.map(item=>item.result!.markdown).join('\n\n'),target))return;
  completed.forEach(item=>item.data.inserted=true);batchTick.value++;
  tell('附件已插入，请手动保存笔记');
}
async function retryBatch(item:UploadItem<QueuedAttachment,UploadedAttachment>){uploadQueue.retry(item.id);await runUploadQueue();}
function dismissBatch(){uploadQueue.items.forEach(item=>uploadQueue.cancel(item.id));if(!uploadBusy.value){uploadQueue.items.splice(0);batchTick.value++;}}
async function retryUpload() {
  const failure = uploadFailure.value;
  if (!failure || uploadBusy.value) return;
  if (note.value?.id !== failure.request.noteId) {
    tell('请返回原笔记重试上传');
    return;
  }
  // An old bookmark stays old after reopening the note; the uploaded attachment
  // is retained for explicit insertion instead of silently using a new caret.
  await uploadFile(failure.file, { ...failure.request, generation: viewEpoch });
}
async function uploadFile(file: File, request: UploadRequest) {
  if (uploadBusy.value) return;
  const id = request.noteId, epoch = request.generation;
  if (!currentView(id, epoch)) {
    tell('插入位置已变化，请重新选择附件');
    return;
  }
  uploadBusy.value = true;
  uploadName.value = file.name;
  uploadFailure.value = undefined;
  error.value = '';
  dialogError.value = '';
  let uploaded: PendingAsset | undefined;
  try {
    const data = new FormData();
    data.append('file', file);
    const asset = await api(`/api/notes/${id}/assets`, 'POST', data, {uploadRequestId:request.requestId ||= crypto.randomUUID()});
    const label = file.name.replace(/[\\[\]]/g, '\\$&');
    const markdown = `${/^image\//.test(asset.mime) ? '![' : '['}${label}](${asset.markdownPath})`;
    uploaded = { noteId: id, markdown, name: file.name };
    const attachments = await api(`/api/notes/${id}/assets`);
    if (!currentView(id, epoch)) {
      pendingAsset.value = uploaded;
      tell('附件已上传，可返回原笔记插入链接');
      return;
    }
    assets.value = attachments;
    const editor = editorRef.value;
    if (!editor) {
      pendingAsset.value = uploaded;
      tell('附件已上传，请打开编辑器后插入');
      return;
    }
    const current = await editor.flush();
    if (!currentView(id, epoch)) {
      pendingAsset.value = uploaded;
      tell('附件已上传，可返回原笔记插入链接');
      return;
    }
    if (request.replacement) {
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/svg+xml'].includes(asset.mime)) {
        pendingAsset.value = uploaded;
        tell('所选附件不是受支持的图片，原图片已保留，可选择位置后插入附件链接');
        return;
      }
      if (!editor.replaceImage(request.replacement, asset.markdownPath)) {
        pendingAsset.value = uploaded;
        tell('原图片已变化，附件已上传，请选择位置后插入');
        return;
      }
      tell('图片已替换，请手动保存笔记');
      return;
    }
    const bookmark = documentEditingEnabled
      ? request.target ? resolveAssetTarget(request.target, current) : undefined
      : { anchor: current.markdown.length, head: current.markdown.length, affinity: 'after' as const };
    if (!bookmark || !editor.insertAsset(documentEditingEnabled ? markdown : `\n${markdown}\n`, bookmark)) {
      pendingAsset.value = uploaded;
      tell('附件已上传，请选择位置后插入');
      return;
    }
    tell('附件已插入，请手动保存笔记');
  } catch (cause) {
    if (uploaded) {
      pendingAsset.value = uploaded;
      tell('附件已上传，请选择位置后插入');
    } else {
      uploadFailure.value = {
        file,
        request,
        message: cause instanceof Error ? cause.message : String(cause),
      };
    }
  } finally {
    uploadBusy.value = false;
  }
}
function clickPreview(event: MouseEvent) {
  const a = (event.target as HTMLElement).closest('a');
  const href = a?.getAttribute('href');
  if (!a || !href) return;
  if (a.dataset.pdfId) {
    event.preventDefault();openOfficePage(a.dataset.pdfId,Number(href.match(/#page=([1-9]\d{0,5})$/)?.[1])||1);
  } else if (a.dataset.noteId) {
    event.preventDefault();
    const fragment = href.includes('#') ? href.slice(href.indexOf('#')) : '';
    void run(() => openMarkdownNote(a.dataset.noteId!, fragment));
  } else if (href.startsWith('#')) {
    event.preventDefault();
    const id=note.value?.id;
    if(id)void run(() => openMarkdownNote(id,href));
  }
}
let searchEpoch = 0;
const filenamePageSize = 20;
const filenameLimit = ref(filenamePageSize);
const localSearchMatches = computed(() =>
  filenameResults(flat.value, query.value, searchDirectory.value, filenameLimit.value + 1),
);
const moreLocalMatches = computed(() => localSearchMatches.value.length > filenameLimit.value);
function visibleFilenameMatches() {
  return localSearchMatches.value.slice(0, filenameLimit.value);
}
function describeSearchFailure(cause: unknown) {
  const code =
    cause instanceof ApiError
      ? String(cause.data.code || (cause.data.error as any)?.code || '')
      : '';
  if (code === 'TOKENIZER_UNAVAILABLE' || code === 'NOT_PREPARED')
    return '内容搜索组件还未准备好，文件名搜索仍可使用。';
  if (code === 'VECTOR_NOT_CONFIGURED') return '按意思搜索还未准备好，文件名搜索仍可使用。';
  if (code === 'INDEX_NOT_READY') return '搜索索引还在准备中，可以稍后重试。';
  return '暂时无法完成内容搜索，请检查连接或搜索设置后重试。文件名搜索仍可使用。';
}
async function searchPage(
  q: string,
  cursor?: string,
  epoch = searchEpoch,
): Promise<SearchOutput | undefined> {
  let response: SearchOutput;
  try {
    response = await api<SearchOutput>('/api/search/advanced', 'POST', {
      query: q,
      mode: searchMode.value,
      ...(searchDirectory.value ? { filters: { directory: searchDirectory.value } } : {}),
      ...(cursor ? { cursor } : {}),
    }, { signal: searchRequest?.signal });
  } catch (e) {
    if (epoch !== searchEpoch) return;
    if (
      cursor &&
      e instanceof ApiError &&
      (e.data.code === 'CURSOR_EXPIRED' || (e.data.error as any)?.code === 'CURSOR_EXPIRED')
    ) {
      tell('索引已更新，搜索结果已重新加载');
      return searchPage(q, undefined, epoch);
    }
    throw e;
  }
  if (query.value !== q || epoch !== searchEpoch) return;
  const items = response.results.map((r) => ({
    id: r.noteId,
    title: r.title,
    relativePath: r.relativePath,
    snippet: r.matches[0]?.snippet || '',
    line: r.matches[0]?.matchLine || r.matches[0]?.startLine || 1,
    headingPath: r.matches[0]?.headingPath || [],
    matches: r.matches,
  }));
  searchDegraded.value = !!response.degraded;
  searchReasons.value = response.reasons || [];
  contentSearchReady.value = !!items.length || !searchReasons.value.some(
    (reason) => ['TOKENIZER_UNAVAILABLE', 'NOT_PREPARED'].includes(reason),
  );
  const local = visibleFilenameMatches();
  results.value = cursor
    ? mergeSearchResults(results.value, items, local)
    : mergeSearchResults(items, local);
  searchCursor.value = response.nextCursor;
  return response;
}
function beginSearch(q: string) {
  clearTimeout(searchTimer);
  searchRequest?.abort();
  searchRequest = q.trim() ? new AbortController() : undefined;
  const epoch = ++searchEpoch;
  searchCursor.value = undefined;
  filenameLimit.value = filenamePageSize;
  results.value = visibleFilenameMatches();
  searchDegraded.value = false;
  searchReasons.value = [];
  searchError.value = '';
  contentSearchReady.value = false;
  searchBusy.value = !!q.trim();
  searchWaiting.value = false;
  if (!q.trim()) return;
  let attempts = 0;
  const search = async () => {
    if (epoch !== searchEpoch) return;
    searchBusy.value = true;
    try {
      if (searchMode.value === 'semantic') {
        const runtime = await api('/api/platform/search-runtime', 'GET', undefined, { signal: searchRequest?.signal });
        if (epoch !== searchEpoch) return;
        vectorReady.value = !!runtime.components?.vectorReady;
        if (!vectorReady.value) throw new ApiError(503, { code: 'VECTOR_NOT_CONFIGURED' });
      }
      const response = await searchPage(q, undefined, epoch);
      if (epoch !== searchEpoch) return;
      searchWaiting.value = !!(
        response &&
        ++attempts < 15 &&
        (response.index.pending || (!response.degraded && !results.value.length && attempts < 3))
      );
      if (searchWaiting.value) searchTimer = setTimeout(() => void search(), 1000);
    } catch (e) {
      if (epoch === searchEpoch) {
        searchError.value = describeSearchFailure(e);
        searchWaiting.value = false;
      }
    } finally {
      if (epoch === searchEpoch) searchBusy.value = false;
    }
  };
  searchTimer = setTimeout(() => void search(), 220);
}
async function moreSearch() {
  if (moreLocalMatches.value) {
    filenameLimit.value += filenamePageSize;
    results.value = mergeSearchResults(results.value, visibleFilenameMatches());
    return;
  }
  if (searchBusy.value || !searchCursor.value) return;
  clearTimeout(searchTimer);
  searchWaiting.value = false;
  const epoch = searchEpoch;
  searchBusy.value = true;
  searchError.value = '';
  try {
    await searchPage(query.value, searchCursor.value, epoch);
  } catch (e) {
    if (epoch === searchEpoch) searchError.value = describeSearchFailure(e);
  } finally {
    if (epoch === searchEpoch) searchBusy.value = false;
  }
}
let directoryScrollTop = 0;
let selectionBeforeSearch = '';
watch([query, searchMode, searchDirectory], async ([value], [previous]) => {
  if (value.trim() && !previous.trim()) {
    directoryScrollTop = treeScroll.value?.scrollTop || 0;
    selectionBeforeSearch = selected.value;
  }
  beginSearch(value);
  if (!previous.trim() && !value.trim()) return;
  await nextTick();
  const scroller = treeScroll.value;
  if (!scroller || query.value !== value) return;
  scroller.scrollTop = value.trim() ? 0 : directoryScrollTop;
  if (!value.trim() && selectionBeforeSearch !== selected.value) {
    scroller.querySelector('.tree-row.selected')?.scrollIntoView({ block: 'nearest' });
  }
});
watch(flat, () => {
  if (!query.value.trim()) return;
  const contentHits = results.value
    .filter((item) => !item.filenameMatch)
    .map((item) => ({ ...item, filenameRank: undefined }));
  results.value = mergeSearchResults(
    contentHits,
    visibleFilenameMatches(),
  );
});
async function focusNotebookSearch() {
  sidebarSearch.value = true;
  sidebarCollapsed.value = false;
  if (compactSidebar.value && !drawer.value) {
    searchOpenedDrawer = document.activeElement === mobileSearchButton.value;
    drawer.value = true;
  }
  await nextTick();
  searchInput.value?.focus({ cursor: 'all' });
}
function prepareTaskDrafts(items:TaskIdea[]){
 if(!items.length)return;
 showQuickCenter('task');
 quickDrafts.value=items;
}
function showQuickCenter(action?:'task'|'schedule'|Event){
  if (!treeLoaded.value||!draftIdentityReady.value||historyWriteLocked.value)return;
  if (!quickCenter.value) {
    searchOrigin.value = { query: query.value, mode: searchMode.value, directory: searchDirectory.value };
    const target = action instanceof Event ? action.currentTarget : document.activeElement;
    searchTrigger = target instanceof HTMLElement ? target : undefined;
  }
  quickDrafts.value=[];
  quickInitial.value=action==='task'||action==='schedule'?action:undefined;
  drawer.value=false;
  createMenuOpen.value=false;
  quickCenter.value=true;
}
async function dismissQuickCenter() {
  const target = searchTrigger;
  searchTrigger = undefined;
  quickCenter.value = false;
  await nextTick();
  if (!quickCenter.value && target?.isConnected && target.getClientRects().length)
    target.focus({ preventScroll: true });
}
async function showLinkedTasks(){
  const target=note.value?.id;
  if(!target||panel.value!=='note')return;
  await run(async()=>{
    await editorRef.value?.flush();
    if(note.value?.id===target&&panel.value==='note')linkedTasks.value=true;
  });
}
async function openTaskTarget(task?: Pick<NoteTask,'task'|'list'> & {occurrence?:string},section:ToDooAppSection='tasks',date?:string){
  quickCenter.value=false;
  linkedTasks.value=false;
  const selection:ToDooSelection=task?{task:task.task,...(task.list?{list:task.list}:{}),...(task.occurrence?{occurrence:task.occurrence}:{})}:date?{date,calendarView:'week'}:{};
  await goApp({app:'to-doo',appSection:section,...selection});
}
async function showAssistant(request?:AiLaunch|Event){
  if (!notesMode.value) await openNotes();
  if (!notesMode.value) return;
  if(request&&'noteIds' in request)aiLaunch.value=request;
  drawer.value=false;
  aiMounted.value=true;
  aiOpen.value=true;
}
const aiNote = computed(() => panel.value==='note' && !primaryDiagram.value && noteInfo.value?.editorMode==='full' ? note.value : undefined);
const aiFolder = computed(() => {
  const path=aiNote.value?.relativePath;
  return path ? path.split('/').slice(0,-1).join('/') : panel.value==='folder'?folder.value:'';
});
const noteImages=computed(()=>assets.value.filter(asset=>/^image\/(png|jpeg|webp)$/.test(asset.mime||'')));
const imageSourceOpen=ref(false);
let mediaTarget:{id:string;revision:number;generation:number;markdown:string;at:ReturnType<NonNullable<typeof editorRef.value>['selection']>}|undefined;
function recognizeInline(src:string){
  const item=assetsByPath.value.get(localPath(src));
  if(!item||!noteImages.value.some(image=>image.id===item.id)){
    tell('请使用当前笔记中已上传的 PNG、JPEG 或 WebP 图片。');return;
  }
  void recognizeMedia({assetId:item.id,noteId:note.value?.id,path:item.relativePath,name:item.name});
}
async function recognizeMedia(value:MediaSource){
 if(value.noteId){
  const editor=editorRef.value;
  if(!editor||formatDisabled.value||note.value?.id!==value.noteId){tell('请在原笔记的编辑模式发起识别');return;}
  const snapshot=await editor.flush();
  if(editor!==editorRef.value||snapshot.noteId!==value.noteId)return;
  mediaTarget={id:snapshot.noteId,revision:snapshot.revision,generation:snapshot.generation,markdown:snapshot.markdown,at:editor.selection()};
 }else mediaTarget=undefined;
 const audio=/\.(mp3|mp4|wav|mpeg|ogg|m4a|flac|webm|aac|mov|m4v|opus|epub)$/i.test(value.path||value.name||'');
 imageSourceOpen.value=false;
 mediaOrigin.value=navigation.currentRoute();
 mediaSource.value=value;
 await goApp(audio?{app:'reading',tool:'media'}:{tool:'ocr'});
 if(panel.value!=='apps'||!['media','ocr'].includes(appsLocation.value.tool||''))mediaSource.value=undefined;
}
watch([panel,()=>appsLocation.value.tool],([p,tool])=>{
 if(p!=='apps'||!['media','ocr'].includes(tool||'')){mediaSource.value=undefined;mediaOrigin.value=undefined;mediaTarget=undefined;}
});
async function insertRecognition(text:string){
 const editor=editorRef.value, target=mediaTarget;
 if(!editor||!target||!text.trim()||target.id!==note.value?.id||formatDisabled.value){tell('原笔记已切换，请先保留本页文字');return;}
 const snapshot=await editor.flush();
 if(editor!==editorRef.value||target.id!==snapshot.noteId||target.revision!==snapshot.revision||target.generation!==snapshot.generation||target.markdown!==snapshot.markdown){
  tell('原笔记已有修改，请复制识别文字后手动核对。');return;
 }
 const body=text.replace(/\r\n?/g,'\n').split('\n').map(line=>'> '+line).join('\n');
 const at={...target.at,head:target.at.anchor};
 if(!editor.insertSourceSnippet(body,target.markdown,at)){tell('插入位置已改变，识别结果保留在此页。');return;}
 const intent=++navigationIntent;confirmedAppLeaveIntent=intent;
 await backFromSettings(intent,{note:target.id});
 tell('已插入笔记草稿，请核对后保存。');
}
const insertAssistantText:PrepareInsertion=async id=>{
  const editor=editorRef.value,kind=editorKind.value;
  const valid=()=>editor===editorRef.value&&aiNote.value?.id===id&&!formatDisabled.value&&panel.value==='note'&&editorKind.value===kind;
  if(!editor||!valid())return;
  const state=await editor.flush();
  if(!valid()||state.noteId!==id||draft.value!==state.markdown)return;
  const at=editor.selection(),headings=normalOutline.value.slice();
  return {headings,async apply(body,position){
    if(!valid())return false;
    const snapshot=await editor.flush();
    if(!valid()||snapshot.noteId!==id||snapshot.markdown!==state.markdown||snapshot.generation!==state.generation||snapshot.revision!==state.revision)return false;
    if(position==='cursor'){
      const offset=Math.max(at.anchor,at.head);
      if(!editor.insertSourceSnippet(body,state.markdown,{...at,anchor:offset,head:offset}))return false;
    }else{
      const next=appendAtHeading(state.markdown,headings,position,body);
      if(!next||!editor.replaceMarkdown(next.text,state.markdown,{anchor:next.anchor,head:next.anchor,affinity:'after'}))return false;
    }
    if(window.innerWidth<1120)aiOpen.value=false;
    return true;
  }};
};
async function captureAiText(): Promise<CapturedText|undefined> {
  const editor=editorRef.value;
  if(!editor || !aiNote.value || formatDisabled.value)return;
  const snapshot=await editor.flush();
  if(editor!==editorRef.value||snapshot.noteId!==aiNote.value?.id)return;
  const target=editor.selection(), text=editor.selectedText();
  if(!text.trim())return;
  const kind=editorKind.value;
  const line=snapshot.markdown.slice(0,Math.min(target.anchor,target.head)).split('\n').length;
  return {text,line,async replace(value:string){
    if(editor!==editorRef.value||formatDisabled.value||kind!==editorKind.value||!aiNote.value||panel.value!=='note')return false;
    const current=await editor.flush();
    if(editor!==editorRef.value||current.noteId!==snapshot.noteId||current.generation!==snapshot.generation||
       current.revision!==snapshot.revision||current.markdown!==snapshot.markdown||formatDisabled.value)return false;
    return editor.insertAsset(value,target);
  }};
}
async function openAiCitation(source:AiCitation){
  if(source.officeId){
    const id=source.officeId,page=Number(source.location?.match(/第\s*(\d+)\s*页/)?.[1]||1);
    await run(async()=>{
      await openOfficeById(id);
      if(activeOffice.value?.id===id){
        officeCitation.value={id,page};
        tell(source.title);
        if(window.innerWidth<1120)aiOpen.value=false;
      }
    });
    return;
  }
  const id=source.noteId;
  if(!id)return;
  await run(async()=>{
    const meta=await api<NoteInfo>('/api/notes/'+encodeURIComponent(id)+'/meta');
    const line=source.line||1;
    if(aiNote.value?.id===id){
      navigation.commit({note:id,line},true);
      await revealLine(line);
    } else await openNote(id,line);
    if(note.value?.id===id && (source.kind==='selection'||dirty.value||source.hash&&source.hash!==meta.contentHash))
      tell('笔记版本或草稿可能与引用不同，行号仅供参考。');
    if(window.innerWidth<1120)aiOpen.value=false;
  });
}
async function organizeAiNote(source:AiCitation,proposal:AiOrganization){
  if(window.innerWidth<1120)aiOpen.value=false;
  await run(async()=>{
    const editor=editorRef.value;
    if(!editor||!source.noteId||aiNote.value?.id!==source.noteId||formatDisabled.value)
      throw Error('请先定位到建议对应的笔记，切换到编辑模式。');
    const snapshot=await editor.flush();
    const [{sha256Hex},{readDocumentProperties,updateDocumentProperties}]=await Promise.all([
      import('../../../shared/sha256'),import('../../../shared/frontmatter')
    ]);
    if(await sha256Hex(snapshot.markdown)!==source.hash)throw Error('原文或草稿已更新，请重新生成整理建议。');
    const tags=readDocumentProperties(snapshot.markdown).properties.find(v=>v.key==='tags')?.value;
    if(tags!=null&&typeof tags!=='string'&&(!Array.isArray(tags)||tags.some(x=>typeof x!=='string')))
      throw Error('原有标签格式特殊，请在笔记属性中手动编辑。');
    const merged=[...new Set([...(Array.isArray(tags)?tags:tags?[tags]:[]),...proposal.tags])];
    const update=updateDocumentProperties(snapshot.markdown,{title:proposal.title,...(proposal.tags.length?{tags:merged}:{})});
    if(!update.ok)throw Error(update.message);
    if(editor!==editorRef.value||editor.session.snapshot().revision!==snapshot.revision||formatDisabled.value||
      !editor.replaceMarkdown(update.markdown,snapshot.markdown))throw Error('笔记或编辑状态已变化，请重新核对。');
    tell('标题和标签已应用到草稿，请核对后手动保存。');
  });
}
async function reviewAiMove(source:AiCitation,path:string){
  if(window.innerWidth<1120)aiOpen.value=false;
  if(!source.noteId||aiNote.value?.id!==source.noteId){tell('请先定位到需要移动的笔记。');return}
  const target=folders.value.find(f=>f.value===path);
  if(!target)tell('建议的目录尚不存在，请手动选择已有目录。');
  await showMove(source.noteId,target?.value);
}
async function quickCommand(id:string){
  quickCenter.value=false;
  await nextTick();
  const command=appCommands.find(item=>item.id===id);
  if(command) await goApp(command.destination);
  else if(id==='note')create('note');
  else if(id==='task'||id==='schedule')showQuickCenter(id);
  else if(id==='clip')openWebCapture();
  else if(id==='whiteboard')create('whiteboard');
  else if(id==='ai')await showAssistant();
  else if(id==='notifications')openNotifications();
  else if(id==='storage'||id==='audit'||id==='transfer')
    await settings('library', true, ++navigationIntent, id === 'transfer' ? 'files' : id);
  else if(id==='daily'||id==='weekly'||id==='monthly')openTemplate(id);
  else if(id==='template')openTemplate('meeting');
  else if(id==='tasks'||id==='calendar')await openTaskTarget(undefined,id);
  else if(id==='linked')await showLinkedTasks();
  else if(id==='home')await browseRoot();
  else if(id==='settings')await settings();
  else if(id==='favorites')await showCollection('favorites');
  else if(id==='trash')await openTrash();
  else if(id==='more')openNavigationTools();
}
function searchShortcut(event: KeyboardEvent) {
  if((event.ctrlKey||event.metaKey)&&!event.altKey&&!event.defaultPrevented&&!event.isComposing&&event.key.toLowerCase()==='k'){
    if(!treeLoaded.value||quickCenter.value)return;
    const overlays=document.querySelectorAll('.n-modal,.ant-modal-mask,.workspace-menu-open,[aria-modal="true"]:not(.workspace-main-menu)');
    if([...overlays].some(el=>el.getClientRects().length&&!el.closest('[class*="-leave-active"]')))return;
    if(event.target instanceof HTMLElement&&!event.target.closest('[class*="-leave-active"]')&&(
      event.target.closest('[role="dialog"],[role="menu"],.excalidraw')||
      (!event.shiftKey&&event.target.closest('input,textarea,select,[contenteditable="true"],.cm-editor,.ProseMirror'))))return;
    event.preventDefault();event.stopPropagation();showQuickCenter();return;
  }
  if (!notesMode.value || event.defaultPrevented || event.isComposing || event.altKey ||
      !(event.ctrlKey || event.metaKey) || !event.shiftKey || event.key.toLowerCase() !== 'f') return;
  const target = event.target;
  if (!(target instanceof HTMLElement) ||
      (target !== document.body && !target.closest('.workspace')) ||
      target.closest('[role="dialog"], [role="menu"], .excalidraw') ||
      document.querySelector('.n-modal, .ant-modal-mask, .workspace-menu-open')) return;
  event.preventDefault();
  event.stopPropagation();
  void focusNotebookSearch();
}
function searchKey(event: KeyboardEvent, index = -1) {
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey ||
      event.altKey || event.shiftKey) return;
  const row = index >= 0;
  if (event.key === 'Escape' && (row || query.value || sidebarSearch.value)) {
    event.preventDefault();
    event.stopPropagation();
    if (row) searchInput.value?.focus();
    else if (query.value) {
      sidebarSearch.value = true;
      query.value = '';
      searchInput.value?.focus();
    } else {
      sidebarSearch.value = false;
      void nextTick(() => globalSearchButton.value?.focus());
    }
    return;
  }
  if (!searching.value || !results.value.length) return;
  if (!row && event.key === 'Enter') {
    event.preventDefault();
    void openSearchResult(results.value[0]);
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? index + 1 : row ? index - 1 : results.value.length - 1;
    const button = treeScroll.value?.querySelectorAll<HTMLButtonElement>('.search-result')[next];
    if (button) button.focus();
    else searchInput.value?.focus();
  }
}
function openSearchResult(result: WorkspaceSearchResult, needle=query.value) {
  quickCenter.value=false;
  return run(async () => {
    const { type, id, relativePath, title, line, filenameMatch } = result;
    if (type === 'folder' || type === 'file') await select({ type, name: title, path: relativePath });
    else if (type === 'office') await openOfficeById(id);
    else await openNote(id, filenameMatch ? line : { line: line || 1, query: searchNeedle(needle) });
  });
}
function shortcut(e: KeyboardEvent) {
  handleSaveShortcut(e, () => {
    if (panel.value === 'note') void save();
    else if (panel.value === 'office') void officeView.value?.save();
  });
}
function hasPendingEdits() {
  return historyWriteLocked.value || dirty.value || annotationsDirty.value || officeDirty.value ||
    !!settingsRef.value?.hasUnsavedChanges() || !!appsRef.value?.hasUnsavedChanges() || blogModel.hasPendingEdits();
}
function blockUpdate() {
  return hasPendingEdits() || busy.value || !!pendingSave.value || noteOpening.value ||
    quickCenter.value || createOpen.value || aiOpen.value || toDooCaptureOpen.value;
}
function unload(e: BeforeUnloadEvent) {
  if (hasPendingEdits()) {
    e.preventDefault();
    e.returnValue = '';
  }
}
onMounted(() => {
  measureDocumentWidth();
  if (typeof ResizeObserver !== 'undefined' && mainRef.value) {
    documentResizeObserver = new ResizeObserver(measureDocumentWidth);
    documentResizeObserver.observe(mainRef.value);
  }
  window.addEventListener('resize', measureDocumentWidth);
  void api('/api/platform/search-runtime')
    .then((state) => {
      vectorReady.value = !!state.components?.vectorReady;
    })
    .catch(() => {});
  stopFeaturePoll = startVisiblePoll(() => refreshFeatures().catch(() => {}), 5000);
  stopCollectionPoll = startVisiblePoll(refreshCollection, 5000, false);
  window.addEventListener('focus', refreshCollection);
  window.addEventListener('dooknow-workspace-changed', workspaceChanged);
  stopGitPoll = startVisiblePoll(async () => {
    if (!moveOpen.value && !libraryFileAction.value && !gitSyncOpen.value)
      await refreshGitStatus().catch(() => {});
  }, 10_000, false);
  void run(async () => {
    const intent = navigationIntent;
    await refresh();
    if (!alive) return;
    if (!treeLoaded.value) {
      // A user action superseded the prefetch while draft identity was pending.
      await refresh();
    }
    if (!currentIntent(intent)) return;
    const legacy = new URLSearchParams(window.location.search);
    const route = readWorkspaceRoute();
    const wasDirectory = route.view === 'apps' && !route.app && !route.tool;
    if (wasDirectory) {
      delete route.view;
      navigation.commit(route,true);
    }
    if (legacy.get('view') === 'apps' &&
        (route.view !== 'apps' || legacy.get('app') === 'library')) navigation.commit(route, true);
    await applyRoute(route, intent);
    if (!currentIntent(intent)) return;
    if (wasDirectory && !legacy.has('app')) openNavigationTools(true);
    void tpl.runAuto(()=>alive&&draftIdentityReady.value)
      .then(async ({changed,missing})=>{
        if(changed&&alive)await refresh();
        if(alive&&missing.length)tell('周期目录缺失，已跳过'+missing.join('、')+'。请在新建笔记中检查设置。');
      })
      .catch(cause=>{if(alive)showError(cause)});
    if (sessionStorage.getItem('dooknow-welcome-action') === 'create-note') {
      create('note', undefined, intent);
      if (createOpen.value) sessionStorage.removeItem('dooknow-welcome-action');
    }
  });
  window.addEventListener('dooknow-open-whiteboard', openDiagramEvent);
  window.addEventListener('dooknow-portable-diagram', portableDiagram);
  window.addEventListener('dooknow-edit-diagram-source', editDiagramSource);
  window.addEventListener('dooknow-git-return-save', returnGitSave);
  window.addEventListener('keydown', searchShortcut, true);
  window.addEventListener('keydown', shortcut);
  window.addEventListener('beforeunload', unload);
});
onBeforeUnmount(() => {
  documentResizeObserver?.disconnect();
  window.removeEventListener('resize', measureDocumentWidth);
  alive = false;
  uploadQueue.items.forEach(item=>uploadQueue.cancel(item.id));
  navigationIntent++;
  invalidateDraftIdentity();
  treeRefreshEpoch++;
  viewEpoch++;
  searchEpoch++;
  editorViews.cancel();
  stopSync();
  gitUnsaved.value = false;
  clearMcpSettings();
  navigation.dispose();
  stopFeaturePoll?.();
  window.removeEventListener('focus', refreshCollection);
  stopCollectionPoll?.();
  clearFeatures();
  clearGitStatus();
  window.removeEventListener('dooknow-workspace-changed', workspaceChanged);
  stopGitPoll?.();
  clearTimeout(searchTimer);
  searchRequest?.abort();
  clearTimeout(noticeTimer);
  window.removeEventListener('dooknow-open-whiteboard', openDiagramEvent);
  window.removeEventListener('dooknow-portable-diagram', portableDiagram);
  window.removeEventListener('dooknow-edit-diagram-source', editDiagramSource);
  if(previewRef.value)clearDiagrams(previewRef.value);
  window.removeEventListener('dooknow-git-return-save', returnGitSave);
  window.removeEventListener('keydown', searchShortcut, true);
  window.removeEventListener('keydown', shortcut);
  window.removeEventListener('beforeunload', unload);
});
const sidebarRef = ref<HTMLElement>();
const mobileSearchButton = ref<HTMLButtonElement>();
let searchOpenedDrawer = false;
const compactSidebar = ref(false);
const notesMode = computed(() => !['settings', 'trash', 'apps'].includes(panel.value));
let sidebarMedia: MediaQueryList | undefined;
function updateSidebarCompact() { compactSidebar.value = !!sidebarMedia?.matches; }
onMounted(() => {
  sidebarMedia = window.matchMedia(compactWorkspaceQuery);
  updateSidebarCompact();
  sidebarMedia.addEventListener('change', updateSidebarCompact);
});
onBeforeUnmount(() => sidebarMedia?.removeEventListener('change', updateSidebarCompact));
async function openNotebookDrawer() {
  searchOpenedDrawer = false;
  drawer.value = true;
  await nextTick();
  if (compactSidebar.value) sidebarRef.value?.querySelector<HTMLElement>('.mobile-only')?.focus();
}
function sidebarEscape(event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented || !compactSidebar.value || !drawer.value) return;
  event.preventDefault();
  event.stopPropagation();
  void closeNotebookDrawer();
}
function createTriggerEscape(event: KeyboardEvent) {
  if (!createMenuOpen.value) return;
  event.preventDefault();
  event.stopPropagation();
  createMenuOpen.value = false;
}
async function closeNotebookDrawer() {
  drawer.value = false;
  await nextTick();
  const target = (searchOpenedDrawer && mobileSearchButton.value) ||
    document.getElementById(notesMode.value ? 'workspace-note-sidebar-toggle' : 'workspace-sidebar-toggle');
  target?.focus({ preventScroll: true });
}

</script>
<template>
  <div
    :class="['workspace', { 'reference-visible':referenceOpen&&panel==='note','ai-visible':aiOpen&&notesMode, 'workspace-platform-shell': activeAppMenu?.id !== 'to-doo', 'workspace-notes-layout': notesMode, 'sidebar-collapsed': panel === 'apps' || (sidebarCollapsed && panel === 'note'), 'app-navigation-embedded': appOwnsNavigation }]"
    :style="{ '--sidebar-width': sidebarWidth + 'px', '--outline-width': outlineWidth + 'px' }"
  >
    <VersionNotice :blocked="blockUpdate" />
    <WorkspaceHeader
      v-if="!notesMode && activeAppMenu?.id !== 'to-doo'"
      :context="panel === 'settings' ? '设置' : panel === 'trash' ? '回收站' : activeAppMenu?.label || appTitle"
      :app="!!activeAppMenu"
      :drawer-open="drawer"
      @open-sidebar="openNotebookDrawer"
      @return-app="returnFromApp"
    />
    <Transition name="scrim">
      <div v-if="drawer && !appOwnsNavigation" class="drawer-scrim" @click="closeNotebookDrawer"></div>
    </Transition>
    <aside v-show="!appOwnsNavigation" id="notebook-navigation" ref="sidebarRef" :class="['sidebar', { open: drawer }]" :inert="appOwnsNavigation || (compactSidebar && !drawer)" aria-label="笔记导航" @keydown.esc="sidebarEscape">
      <div class="brand">
        <button v-if="notesMode" class="notebook-home-button" type="button" title="返回知识库首页"
          aria-label="返回知识库首页" @click="browseRoot">
          <Icon name="book" :size="23" /><strong>DooKnow</strong>
        </button>
        <template v-else>
          <Icon :name="activeAppMenu?.icon || 'book'" :size="31" /><strong>{{ activeAppMenu?.label || 'DooKnow' }}</strong>
        </template>
        <button class="mobile-only icon-button" aria-label="关闭侧栏" @click="closeNotebookDrawer">
          <Icon name="close" />
        </button>
      </div>
      <nav v-if="panel === 'settings'" class="settings-sidebar" aria-label="设置分类">
        <button class="settings-return" @click="returnSettings">
          <Icon name="back" :size="18" /><span>{{settingsReturnLabel}}</span>
        </button>
        <button
          v-for="item in settingsSections"
          :key="item.key"
          :aria-current="activeSetting === item.key ? 'page' : undefined"
          @click="settings(item.key)"
        >
          <Icon :name="item.icon" :size="18" /><span>{{ item.label }}</span>
        </button>
      </nav>
      <div v-show="panel !== 'settings' && panel !== 'apps'" class="notebook-sidebar-content">
        <div class="sidebar-actions">
          <button v-if="!sidebarSearch && !searching" ref="globalSearchButton" class="global-search-trigger" type="button"
            aria-label="统一搜索与快捷操作" title="搜索笔记、文件、项目、任务和操作" @click="showQuickCenter">
            <Icon name="search" :size="16"/><span>统一搜索</span><kbd v-if="!compactSidebar" class="search-shortcut">{{ globalShortcutLabel }}</kbd>
          </button>
          <AInput
            v-else
            ref="searchInput"
            v-model:value="query"
            allow-clear
            placeholder="搜索笔记与目录"
            aria-label="搜索笔记与目录"
            aria-keyshortcuts="Control+Shift+F Meta+Shift+F"
            aria-describedby="notebook-search-help"
            autocomplete="off"
            enterkeyhint="go"
            @keydown="searchKey"
          >
            <template #prefix><Icon name="search" :size="16" /></template>
            <template #suffix>
              <kbd v-if="!query && !compactSidebar" class="search-shortcut" aria-hidden="true">{{ searchShortcutLabel }}</kbd>
            </template>
          </AInput>
          <span id="notebook-search-help" class="sr-only">按 Ctrl 或 ⌘ 加 Shift 加 F 搜索。用上下键选择，回车打开，Esc 返回。</span>
          <div class="sidebar-create">
            <AButton
              type="primary"
              :disabled="!treeLoaded"
              aria-label="新建笔记"
              title="新建笔记"
              @click="create('note')"
              ><template #icon><Icon name="plus" :size="16" /></template><span class="sidebar-create-label">新建</span></AButton
            ><APopover v-model:open="createMenuOpen" trigger="click" placement="bottomRight">
              <template #content
                ><div
                  class="create-menu create-groups"
                  role="dialog"
                  aria-label="创建与导入"
                  @keydown.esc.stop="createMenuOpen = false"
                >
                  <section>
                    <strong>新建</strong>
                    <button :disabled="!treeLoaded" @click="createMenuOpen=false;create('note')"><Icon name="file"/>新建笔记</button>
                    <button :disabled="!treeLoaded" @click="createMenuOpen=false;create('folder')"><Icon name="folder"/>新建文件夹</button>
                    <button :disabled="!treeLoaded" @click="openTemplate('daily')"><Icon name="calendar"/>模板与周期笔记</button>
                    <button :disabled="!treeLoaded" @click="managePeriod()"><Icon name="clock"/>管理周期规则</button>
                  </section>
                  <section>
                    <strong>图形</strong>
                    <button :disabled="!treeLoaded" @click="createMenuOpen=false;create('whiteboard')"><Icon name="whiteboard"/>新建白板</button>
                    <button :disabled="!treeLoaded" @click="createMenuOpen=false;create('mindmap')"><Icon name="graph"/>新建脑图</button>
                    <button :disabled="!treeLoaded" @click="createMenuOpen=false;create('flowchart')"><Icon name="code"/>新建流程图</button>
                  </section>
                  <section>
                    <strong>导入与收集</strong>
                    <button :disabled="!treeLoaded" @click="openWebCapture"><Icon name="link" />保存网页</button>
                    <button @click="openImport"><Icon name="file" />导入 Markdown</button>
                    <button :disabled="!treeLoaded || !!libraryUpload" @click="pickLibraryFiles('files')"><Icon name="upload" />上传文件</button>
                    <button :disabled="!treeLoaded || !!libraryUpload" @click="pickLibraryFiles('folder')"><Icon name="folder" />上传文件夹</button>
                  </section>
                </div></template
              >
              <button
                class="create-more"
                type="button"
                aria-label="创建与导入"
                title="创建与导入"
                :aria-expanded="createMenuOpen"
                @keydown.esc="createTriggerEscape"
              >
                <Icon name="chevron" :size="12" />
              </button>
            </APopover>
          </div>
        </div>
        <div class="tree-heading">
          <button v-if="sidebarSearch || searching" type="button" class="icon-button" aria-label="统一搜索与快捷操作" title="统一搜索与快捷操作 (Ctrl / ⌘ K)" :disabled="!treeLoaded" @click="showQuickCenter"><Icon name="search" :size="16"/></button>
          <span v-if="searching">搜索结果</span>
          <APopover v-else trigger="click" placement="bottomLeft" v-model:open="noteViewsOpen">
            <template #content>
              <div class="create-menu" role="group" aria-label="笔记视图">
                <button type="button" @click="noteViewsOpen=false;goApp({tool:'inbox'})"><Icon name="download"/>统一收集箱</button>
                <button type="button" @click="noteViewsOpen=false;goApp({app:'graph', graphView:'notes',graphNote:panel==='note'?note?.id:undefined})"><Icon name="graph"/>知识图谱</button>
                <button type="button" @click="noteViewsOpen=false;goApp({tool:'cross'})"><Icon name="list"/>跨目录笔记</button>
                <button type="button" @click="noteViewsOpen=false;goApp({tool:'offline'})"><Icon name="hard-drive"/>离线笔记</button>
                <button v-if="rootManual" type="button" @click="noteViewsOpen=false;libraryOrder.setMode('', 'name-asc')"><Icon name="ordered"/>恢复顶层默认排序</button>
              </div>
            </template>
            <button class="note-views" data-library-folder="" type="button" aria-label="笔记本视图" :aria-expanded="noteViewsOpen">笔记本<Icon name="chevron" :size="12"/></button>
          </APopover>
          <span v-if="!searching" ref="treePullHandle" class="tree-pull-handle" title="向下拖动刷新目录" aria-hidden="true"></span>
          <button v-if="!searching" type="button" class="icon-button" aria-label="打开知识助手" title="AI 知识助手" @click="showAssistant"><Icon name="sparkles" :size="16"/></button>
          <button v-if="searching && (searchDirectory || searchMode !== 'hybrid')" class="text-link search-reset"
            type="button" @click="searchDirectory = ''; searchMode = 'hybrid'; searchInput?.focus()">重置筛选</button>
          <button
            v-if="!searching"
            class="icon-button"
            :disabled="!treeLoaded"
            aria-label="新建文件夹"
            @click="create('folder')"
          >
            <Icon name="plus" /></button
          ><button v-if="!searching" class="icon-button" aria-label="刷新目录" title="刷新目录，也可在目录顶部下拉刷新" :disabled="treeRefreshing" :aria-busy="treeRefreshing" @click="run(refresh)">
            <Icon name="refresh" :size="17" />
          </button>
        </div>
        <div v-if="searching" class="search-options">
          <label class="sr-only" for="workspace-search-mode">搜索模式</label>
          <ASelect
            id="workspace-search-mode"
            v-model:value="searchMode"
            :options="[
              { label: '混合检索', value: 'hybrid' },
              { label: '文本检索', value: 'text' },
              { label: vectorReady ? '语义检索' : '语义检索（需准备）', value: 'semantic' },
            ]"
          />
          <label class="sr-only" for="workspace-search-directory">搜索目录</label>
          <DirectoryTreeSelect
            id="workspace-search-directory"
            v-model:value="searchDirectory"
            :folders="folders"
            label="搜索目录"
            root-label="所有目录"
          />
        </div>
        <TreePullRefresh v-if="!searching && treeLoaded" :scroller="treeScroll" :handle="treePullHandle"
          :disabled="treeRefreshing || busy || !!treeMenuPath || moveOpen" :refresh="() => run(refresh)" />
        <div ref="treeScroll" class="tree-scroll" :aria-busy="searching ? searchBusy || searchWaiting : treeRefreshing"
          @pointerdown="libraryPointerDown" @keydown="libraryOrderKey">
          <template v-if="searching">
            <p class="search-scope" :role="searchBusy || searchWaiting ? undefined : 'status'">{{ searchScopeLabel }}</p>
            <p v-if="searchDegraded && !searchError" class="search-feedback" role="status">
              {{ searchFeedback }}<button
                v-if="showSearchSettings"
                class="text-link"
                @click="settings('search')"
              >
                检查搜索设置
              </button>
            </p>
            <p
              v-if="searchBusy || searchWaiting"
              class="search-feedback"
              role="status"
              aria-live="polite"
            >
              <span class="loading-dot" aria-hidden="true"></span>
              {{ searchBusy ? '正在搜索…' : '搜索索引正在更新，请稍候…' }}
            </p>
            <div v-if="searchError" class="search-feedback">
              <AAlert type="error" :message="searchError" role="alert" />
              <AButton size="small" @click="searchCursor ? moreSearch() : beginSearch(query)"
                >重试搜索</AButton
              >
              <AButton size="small" @click="settings('search')">检查搜索设置</AButton>
            </div>
            <button
              v-for="(r, index) in results"
              :key="r.id"
              class="search-result"
              type="button"
              :aria-current="selected === r.relativePath ? 'page' : undefined"
              @click="openSearchResult(r)"
              @keydown="searchKey($event, index)"
            >
              <b><Icon :name="r.type === 'folder' ? 'folder' : 'file'" :size="15" /><SearchMatchText :text="r.title" :pattern="searchHighlight" /></b>
              <small class="search-result-path" :title="r.relativePath">
                <SearchMatchText :text="r.relativePath" :pattern="searchHighlight" />
              </small>
              <small v-if="!r.filenameMatch && r.line">第 {{ r.line }} 行</small>
              <span v-if="r.snippet" class="search-result-excerpt">
                <SearchMatchText :text="r.snippet" :pattern="searchHighlight" />
              </span>
            </button>
            <p v-if="results.length" class="muted search-results-count" aria-live="polite">
              已显示 {{ results.length }}
              {{ results.some((item) => item.type === 'folder' || item.type === 'file' || item.type === 'office') ? '项' : '篇' }}
            </p>
            <p v-else-if="searchError && !contentSearchReady" class="muted empty-search">没有匹配的文件名或路径</p>
            <AButton
              v-if="moreLocalMatches || (searchCursor && !searchError)"
              :loading="searchBusy && !moreLocalMatches"
              :disabled="searchBusy && !moreLocalMatches"
              @click="moreSearch"
              >加载更多搜索结果</AButton
            >
            <p
              v-if="
                !results.length && !searchBusy && !searchWaiting && !searchError && !searchDegraded
              "
              class="muted empty-search"
            >没有匹配的笔记</p>
            <button
              v-if="!results.length && !searchBusy && !searchWaiting"
              class="text-link search-restart"
              type="button"
              @click="query = ''; searchInput?.focus()"
            >清空搜索</button></template
          ><LoadingState
            v-else-if="!treeLoaded && treeRefreshing"
            variant="list"
            label="正在读取目录…"
          /><div v-else-if="!treeLoaded" class="tree-load-error">
            <p class="muted">目录暂时无法读取</p>
            <AButton size="small" @click="run(refresh)">重新加载目录</AButton>
          </div><TreeBranch
            v-else
            :entries="tree"
            :sort-entries="sortEntries"
            :selected="selected"
            :expanded="expandedFolders"
            :menu-path="treeMenuPath"
            @select="select"
            @menu="showTreeMenu"
            @toggle="toggleExpandedFolder"
          />
        </div>
        <div v-if="gitAvailable" class="sidebar-tools">
          <button type="button" class="sidebar-tool-button"
            aria-label="同步与提交" title="同步与提交" aria-haspopup="dialog"
            :aria-expanded="gitSyncOpen" @click="gitSyncOpen = true">
            <Icon name="git-branch" :size="16" />
            <span>同步与提交</span>
            <small v-if="gitChangeCount !== undefined" :class="{ 'has-changes': gitChangeCount > 0 }">
              {{ gitChangeCount ? gitChangeCount + ' 项变更' : '无变更' }}
            </small>
            <Icon name="chevron" :size="13" />
          </button>
        </div>
      </div>
    </aside>
    <WorkspaceFooter
      v-if="!appOwnsNavigation"
      :username="props.username"
      :active="panel"
      :collection="collection"
      :pinned-apps="pinnedApps"
      :active-app="appsApp"
      :compact="compactSidebar"
      :tool="appsLocation.tool"
      @quick-center="showQuickCenter"
      @notifications="openNotifications"
      @collection="showCollection"
      @settings="settings"
      @trash="openTrash()"
      @logout="logout"
      @notes="openNotes"
      @more="openNavigationTools"
      @open-app="openAppShortcut"
      @return-app="returnFromApp"
      @order-not-saved="tell('侧栏顺序仅在本次会话中有效')"
      @order-changed="tell('侧栏已在其他标签页更新，请按最新顺序重新拖动')"
    />
    <NavigationTools v-if="navigationToolsOpen" :settings="navigationToolsOpen === 'settings'" :compact="compactSidebar" :pinned-apps="pinnedApps"
      @close="navigationToolsOpen=undefined" @open="openAppShortcut" @pin="toggleAppPin"
      @favorite="changeFavorite" @collection="showCollection" />
    <NModal v-model:show="noticesOpen" preset="card" title="通知中心" aria-label="通知中心" class="dialog-card">
      <Notifications v-if="noticesOpen"
        @thread="id=>{noticesOpen=false;goApp({app:'assistant'},{threadId:id,job:'ask',question:'',noteIds:[]})}"
        @reminder="card=>{noticesOpen=false;openReminderTarget(card)}"
        @action="noticeAction"
      />
    </NModal>
    <GitSyncDrawer v-if="gitAvailable" ref="gitSyncOverlay" v-model:show="gitSyncOpen" @return-save="returnGitSave" />
    <DocumentProperties v-if="propertiesOpen" :markdown="propertiesSource" :read-only="formatDisabled" @apply="applyProperties" @close="propertiesOpen=false" />
    <ReferencePane v-if="referenceMounted&&note" v-show="referenceOpen&&panel==='note'" :visible="referenceOpen&&panel==='note'" :entries="flat" :note-id="note.id" :disabled="formatDisabled" @quote="insertReference" @close="referenceOpen=false" />
    <AiPanel :draft-scope="draftScope" v-if="aiMounted" v-show="aiOpen&&notesMode" :visible="aiOpen&&notesMode" :entries="flat" :launch="aiLaunch"
      :note-id="aiNote?.id" :folder="aiFolder" :folders="folders" :dirty="dirty" :capture="captureAiText"
      :insert="insertAssistantText"
      @expand="request=>goApp({app:'assistant'},request)"
      @close="aiOpen=false" @settings="settings('ai')" @cite="openAiCitation" @refresh="run(refresh)"
      @organize="organizeAiNote" @move="reviewAiMove" />
    <QuickCenter v-if="quickCenter" :initial-query="searchOrigin?.query || ''" :allow-sidebar="notesMode"
      :folders="folders" v-model:mode="searchMode" v-model:directory="searchDirectory"
      :library="{query,hits:results,busy:searchBusy||searchWaiting,feedback:searchError||(searchDegraded?searchFeedback:''),more:!!searchCursor||moreLocalMatches,loadMore:moreSearch}"
      @library-query="value=>query=value" @pin="pinLibrarySearch"
      :entries="flat" :task-drafts="quickDrafts" :draft-scope="draftScope" :recent-visits="recentVisits"
      @go="next=>{quickCenter=false;goApp(next)}" :initial-action="quickInitial" :has-note="panel==='note'&&!!note&&!primaryDiagram"
      @schedule="date=>openTaskTarget(undefined,'calendar',date)"
      @close="dismissQuickCenter" @command="quickCommand" @open="openSearchResult" @task="openTaskTarget" />
    <LinkedTasks v-if="linkedTasks&&note" :key="note.id" :note-id="note.id" :checks="uncheckedLines" :all-checks="allChecks" :sync-check="syncCheck" :pinned="tasksPinned" @pin="toggleTaskPin"
      @open="openTaskTarget" @close="linkedTasks=false" @capture="captureNoteTask" />
    <ResourcePublication v-if="publishFolder!==undefined" :key="publishFolder" :folder="publishFolder" @close="publishFolder=undefined" />
    <NoteBacklinks v-if="backlinksOpen && note" :note-id="note.id" @open="openBacklink" @close="backlinksOpen=false" />
    <DiagramSaveDialog v-if="diagramSaveContext" :needs="diagramSaveContext.needs" :busy="diagramSaveBusy" :error="diagramSaveError" @generate="finishDiagramSave(true)" @source-only="finishDiagramSave(false)" @close="diagramSaveContext=undefined" />
    <SidebarResizer v-if="!appOwnsNavigation" v-model="sidebarWidth" :default-size="240" @commit="saveSidebarWidth" />
    <main
      ref="mainRef"
      :class="['main-content', { 'utility-scroll': ['settings', 'trash', 'apps'].includes(panel) }]"
      :aria-busy="noteOpening || (!treeLoaded && treeRefreshing)"
      :tabindex="['settings', 'trash', 'apps'].includes(panel) ? 0 : undefined"
    >

      <div v-if="notesMode && compactSidebar && !(note && panel === 'note')" class="notes-directory-entry">
        <button id="workspace-note-sidebar-toggle" type="button" class="icon-button" aria-label="打开侧栏" aria-controls="notebook-navigation" :aria-expanded="drawer" @click="openNotebookDrawer"><Icon name="sidebar" :size="18" /><span>目录</span></button>
        <button ref="mobileSearchButton" type="button" class="icon-button" aria-label="搜索知识库" aria-haspopup="dialog" :aria-expanded="quickCenter" @click="showQuickCenter">
          <Icon name="search" :size="18" /><span>搜索</span>
        </button>
        <button type="button" class="icon-button" aria-label="AI 知识助手" @click="showAssistant"><Icon name="sparkles" :size="18"/><span>AI</span></button>
      </div>
      <div v-if="noteOpening || (!treeLoaded && treeRefreshing)" class="workspace-load-progress">
        <LoadingState variant="inline" :label="noteOpening ? '正在打开笔记…' : '正在读取目录…'" />
      </div>
      <NAlert
        v-if="props.serviceUnavailable"
        type="warning"
        class="global-error service-unavailable"
        role="alert"
      >
        {{ props.serviceUnavailable }}
        <AButton size="small" @click="emit('retry-service')">重新检查服务</AButton>
      </NAlert>
      <NAlert v-if="error" type="error" closable @close="error = ''" class="global-error">{{
        error
      }}</NAlert>
      <NAlert v-if="libraryUpload" type="info" class="global-error" role="status">
        正在上传到 {{ libraryUpload.folder || '知识库根目录' }}（{{ libraryUpload.processed }}/{{ libraryUpload.total }}）
      </NAlert>
      <div v-if="uploadBusy" class="asset-upload-status" role="status" aria-live="polite" aria-busy="true">
        <span class="upload-progress-indicator" aria-hidden="true"></span>
        <span>上传中 · {{ uploadName }}</span>
      </div>
      <div v-if="uploadFailure && note?.id === uploadFailure.request.noteId && panel === 'note'" class="asset-upload-status upload-failure" role="alert">
        <span>{{ uploadFailure.file.name }} 上传失败：{{ uploadFailure.message }}</span>
        <AButton size="small" :disabled="uploadBusy" @click="retryUpload">重试上传</AButton>
      </div>
      <div v-if="batchItems.length && note?.id===batchContext?.noteId && panel==='note'" class="batch-upload-panel" aria-label="批量附件上传">
        <div v-for="item in batchItems" :key="item.id" class="batch-upload-item">
          <span>{{ item.data.file.name }}</span><span>{{ item.data.inserted?'已插入':({queued:'等待上传',uploading:'正在上传',succeeded:'待插入',failed:'上传失败',cancelled:'已取消'})[item.state] }}</span>
          <span v-if="item.error" role="alert">{{ item.error }}</span>
          <AButton v-if="item.state==='failed'" size="small" :disabled="uploadBusy" @click="retryBatch(item)">重试此附件</AButton>
        </div>
        <AButton v-if="batchItems.some(item=>item.state==='succeeded'&&!item.data.inserted)" size="small" :disabled="uploadBusy" @click="insertBatch(true)">插入已上传附件</AButton>
        <AButton size="small" :disabled="uploadBusy" @click="dismissBatch">清除上传记录</AButton>
      </div>
      <CollectionWorkspace v-if="panel === 'collection' && collection !== 'notes'" :kind="collection" :feed="collectionFeed" :favorite-busy="favoriteBusy" :menu-path="treeMenuPath" @select="select" @menu="showTreeMenu" @favorite="favoriteCard" @create="createFromCollection" />
      <DiagramDocumentWorkspace v-if="note && primaryDiagram" v-show="panel==='note'" ref="diagramRef" :key="'primary-'+note.id" :note-id="note.id" :relative-path="note.relativePath" :draft-scope="draftScope" :shared="note.shared" :share-busy="shareBusy" :autosave-paused="revisionsOpen || leaveOpen" @share="manageShare" @dirty="boardDirty=$event" @saved="onBoardSaved" @history="history()" @root="browseRoot" @folder="select" @close="select({type:'folder',name:folder,path:folder})">
        <template #navigation>
          <DocumentNavigation
            :compact="compactSidebar"
            :drawer-open="drawer"
            @open-sidebar="openNotebookDrawer"
            :sidebar-collapsed="sidebarCollapsed"
            :can-back="navigationState.canBack"
            :can-forward="navigationState.canForward"
            @toggle-sidebar="sidebarCollapsed = !sidebarCollapsed"
            @back="navigation.back()"
            @forward="navigation.forward()"
          />
        </template>
      </DiagramDocumentWorkspace>
      <section v-if="note && !primaryDiagram " v-show="panel === 'note'" class="note-workspace">
        <header class="note-header" :class="{'compact-note-header':compactNoteHeader}">
          <NoteTabs :locked="dirty||busy||noteOpening" v-if="draftScope" :scope="'dooknow.tabs:'+JSON.stringify([draftScope.ownerId,draftScope.knowledgeId])" :current="note.id" :entries="flat" @open="id=>run(()=>openNote(id))" @home="browseRoot" />
          <div class="note-topline">
            <DocumentNavigation
              :compact="compactSidebar"
            :drawer-open="drawer"
            @open-sidebar="openNotebookDrawer"
            :sidebar-collapsed="sidebarCollapsed"
              :can-back="navigationState.canBack"
              :can-forward="navigationState.canForward"
              @toggle-sidebar="sidebarCollapsed = !sidebarCollapsed"
              @back="navigation.back()"
              @forward="navigation.forward()"
            />
            <div class="note-title-status">
              <DocumentBreadcrumb
                :relative-path="note.relativePath"
                :title="note.title"
                @root="browseRoot"
                @folder="select"
              />
              <span v-if="compactNoteHeader && noteInfo?.editorMode === 'full'" role="status" aria-live="polite"
                class="save-state" :class="{dirty}" :title="localDraftMessage || noteSaveLabel">
                {{ noteSaveLabel }}
                <span v-if="localDraftMessage && noteSaveLabel === '草稿在本机'" class="sr-only local-draft-status">
                  {{ localDraftMessage }}
                </span>
              </span>
            </div>
            <div class="toolbar">
              <EditorHistoryControls
                v-if="noteInfo?.editorMode === 'full' && !compactNoteHeader"
                :state="editorState"
                :disabled="formatDisabled"
                @history="editorRef?.editHistory($event)"
              />
              <AButton
                v-if="pendingSave?.noteId === note.id"
                :disabled="busy"
                @click="
                  run(async () => {
                    await checkSave();
                  })
                "
                >核对保存结果</AButton
              >
              <AButton v-if="pendingDelete && !deleteOpen" @click="run(checkDelete)"
                >核对删除结果</AButton
              >
              <button class="icon-button" type="button" aria-label="AI 知识助手" title="AI 知识助手" :aria-expanded="aiOpen" @mousedown.prevent @click="aiOpen?aiOpen=false:showAssistant()"><Icon name="sparkles" :size="18"/></button>
              <AButton
                class="favorite-button"
                :class="{ 'is-favorite': currentFavorite }"
                :title="currentFavorite ? '取消收藏' : '收藏'"
                :aria-label="currentFavorite ? '取消收藏' : '收藏'"
                :aria-pressed="currentFavorite"
                :disabled="favoriteBusy || noteOpening"
                @click="run(() => toggleFavorite(note!.id))"
                ><template #icon><Icon name="star" /></template
              ></AButton>
              <AButton
                class="share-button"
                :class="{ 'is-shared': note.shared }"
                :title="note.shared ? '已分享，保存后的修改将同步公开；点击管理分享' : '分享'"
                :aria-describedby="note.shared ? 'note-sharing-state' : undefined"
                aria-label="分享"
                :loading="shareBusy"
                :disabled="shareBusy"
                @click="manageShare"
                ><template #icon><Icon name="share" /></template>{{ note.shared ? '已分享' : '分享' }}</AButton
              >
              <div v-if="noteInfo?.editorMode === 'full'" class="note-save-group">
                <span v-if="!compactNoteHeader" role="status" aria-live="polite" class="save-state" :class="{ dirty }" :title="localDraftMessage || noteSaveLabel">
                  {{ noteSaveLabel }}
                  <span v-if="localDraftMessage && noteSaveLabel === '草稿在本机'" class="sr-only local-draft-status">
                    {{ localDraftMessage }}
                  </span>
                </span>
                <AButton
                  class="save-button"
                  title="保存原文 (Ctrl / ⌘ + S)"
                  aria-keyshortcuts="Control+S Meta+S"
                  aria-label="保存"
                  type="primary"
                  :loading="busy"
                  :disabled="busy || !!props.serviceUnavailable || (!dirty && pendingSave?.noteId !== note.id)"
                  @click="save()"
                ><template #icon><Icon name="save" /></template>保存</AButton>
              </div>
              <NoteActions
                :key="note.id"
                v-model:line-numbers="showLineNumbers"
                :full-editor="noteInfo?.editorMode === 'full'"
                :source-editor="mode !== 'preview' && (!documentEditingEnabled || editorKind === 'source')"
                :uploading="uploadBusy || uploadPreparing"
                @move="showMove"
                @download="downloadNote"
                @portable="exportPortableNote"
                @history="history()"
                @upload="prepareUpload"
                @delete="confirmDelete"
              >
                <template #organize="{ close: closeNoteMenu }" v-if="noteInfo?.editorMode === 'full'">
                  <div class="note-extra-paired">
                    <button type="button" :disabled="formatDisabled" @click="closeNoteMenu();openProperties()"><Icon name="settings" />笔记属性</button>
                    <button type="button" @click="closeNoteMenu();backlinksOpen = true"><Icon name="link" />反向引用</button>
                  </div>
                  <div class="note-extra-paired">
                    <button type="button" :disabled="formatDisabled" @click="closeNoteMenu();openReference()"><Icon name="book"/>对照阅读</button>
                    <button type="button" @click="closeNoteMenu();goApp({app:'graph',graphView:'notes',graphNote:note?.id})"><Icon name="graph"/>查看笔记关系</button>
                    <button v-if="noteImages.length" type="button" :disabled="formatDisabled" @click="closeNoteMenu();imageSourceOpen=true"><Icon name="image"/>识别图片文字</button>
                  </div>
                </template>
                <template #export v-if="noteInfo?.editorMode === 'full'">
                  <div class="note-extra-paired">
                    <button type="button" @click="exportReading(false)"><Icon name="download" />导出 HTML</button>
                    <button type="button" @click="exportReading(true)"><Icon name="printer" />打印笔记</button>
                  </div>
                </template>
                <template #tasks>
                  <div class="note-extra-paired">
                    <button type="button" aria-label="创建关联任务" @click="captureNoteTask()"><Icon name="task" />新建任务</button>
                    <button type="button" aria-label="关联任务" @click="showLinkedTasks"><Icon name="list"/>查看与转化</button>
                  </div>
                </template>
              </NoteActions>
            </div>
          </div>
          <span v-if="note.shared" id="note-sharing-state" class="sr-only">已分享，保存后的修改将同步公开。点击分享可管理公开状态。</span>
          <div v-if="noteInfo?.editorMode === 'full'" class="document-format-row" :class="{ 'is-reading': mode === 'preview' }">
            <NoteEditorTools
              v-if="mode !== 'preview'"
              :key="`${note.id}:${editorGeneration}`"
              ref="editorTools"
              :editor="editorRef"
              :label="documentEditingEnabled ? '正文格式' : 'Markdown 格式'"
              :state="editorState"
              :disabled="formatDisabled"
              allow-private-resources
              :uploading="uploadBusy || uploadPreparing"
              @whiteboard="openBoardPicker"
              @upload="prepareUpload"
              @warning="tell"
            />
            <div class="mode-row">
              <EditorModes
                v-if="documentEditingEnabled"
                :kind="editorKind"
                :reading="mode === 'preview'"
                :split="mode === 'split'"
                @edit="switchEditing"
                @read="changeNoteView('preview')"
                @split="changeNoteView($event ? 'split' : 'edit')"
              />
              <div v-if="!documentEditingEnabled" class="mode-tabs">
                <button
                  :aria-pressed="mode === 'edit'"
                  :class="{ active: mode === 'edit' }"
                  @click="changeNoteView('edit')"
                >
                  编辑</button
                ><button
                  :aria-pressed="mode === 'preview'"
                  :class="{ active: mode === 'preview' }"
                  @click="changeNoteView('preview')"
                >
                  预览</button
                ><button
                  :aria-pressed="mode === 'split'"
                  :class="{ active: mode === 'split' }"
                  @click="changeNoteView('split')"
                >
                  分屏
                </button>
              </div>
              <APopover
                v-if="outlineUsesPopup"
                v-model:open="outlineOpen"
                trigger="click"
                placement="bottomRight"
                destroy-tooltip-on-hide
              >
                <template #content>
                  <DocumentOutline
                    v-if="outlineOpen"
                    v-model:collapsed="collapsedOutline"
                    class="outline-popup"
                    :headings="normalOutline"
                    :active-line="activeHeading"
                    @select="goToHeading"
                    @keydown.esc.stop="closeOutlineFromKeyboard"
                  />
                </template>
                <AButton
                  ref="outlineTrigger"
                  class="outline-toggle"
                  type="text"
                  size="small"
                  aria-label="章节目录"
                  title="章节目录"
                  :aria-expanded="outlineOpen"
                  @keydown.esc="closeOutlineFromKeyboard"
                  ><Icon name="list" :size="17" /><span class="outline-toggle-label"
                    >章节目录</span
                  ></AButton
                >
              </APopover>
              <AButton
                v-else
                class="outline-toggle"
                type="text"
                size="small"
                aria-label="章节目录"
                :title="outlineDocked ? '收起章节目录' : '显示章节目录'"
                :aria-expanded="outlineDocked"
                @click="outlineDocked = !outlineDocked"
                ><Icon name="list" :size="17" /><span class="outline-toggle-label">章节目录</span></AButton
              >
              <EditorHistoryControls
                v-if="compactNoteHeader"
                :state="editorState"
                :disabled="formatDisabled"
                @history="editorRef?.editHistory($event)"
              />
            </div>
          </div>
        </header>
        <LiveBlocks v-if="panel==='note' && noteInfo?.editorMode==='full' && /\{\{项目:/.test(draft)" :key="note.id" :content="draft" />
        <LinkedTasks v-if="tasksPinned&&!linkedTasks&&panel==='note'" :key="note.id" inline pinned
          :note-id="note.id" :checks="[]" @pin="toggleTaskPin" @open="openTaskTarget" @capture="captureNoteTask"/>
        <LargeFileWorkspace
          v-if="noteInfo && noteInfo.editorMode !== 'full'"
          ref="largeRef"
          :note="noteInfo"
          :assets="assets"
          :draft-scope="draftScope"
          :service-unavailable="props.serviceUnavailable"
          :inert="!draftIdentityReady || noteOpening || editorTransfer ? '' : undefined"
          :initial-line="noteLine || (note.id === initialNoteId ? initialLine : undefined)"
          :key="note.id"
          @dirty="(v) => (largeDirty = v)"
          @saved="onLargeSaved"
        />
        <template v-else>
          <AAlert
            v-if="draftError"
            type="warning"
            :message="draftError"
            role="alert"
            class="local-draft-alert"
          />
          <DraftRecovery
            v-if="recoveryDraft"
            :draft="recoveryDraft"
            :base-changed="recoveryDraft.baseRevision !== currentDraftBase()"
            :busy="draftBusy"
            @restore="localDrafts.restore"
            @discard="run(localDrafts.discard)"
          />
          <div v-if="pendingAsset?.noteId === note.id" class="editor-warning"><span>{{pendingAsset?.name}} 已上传，请选择插入位置。</span><AButton size="small" @click="insertPendingAsset">插入已上传附件</AButton></div>
          <p v-if="editorHint" class="editor-warning" role="status">{{editorHint}}</p>
          <div class="document-body">
            <div class="document-surface">
              <div :class="['editor-panels', mode]">
                <section v-show="mode !== 'preview'" class="editor-panel">
                  <div class="panel-label">{{documentEditingEnabled && editorKind === 'document'?'文档编辑':'Markdown'}} <span>手动保存 · Ctrl+S</span></div>
                  <NoteEditorHost
                    :note-id="note.id"
                    :resolve-image="resolveEditorImage"
                    @open-link="openEditorLink"
                    @upload-file="uploadPastedFile"
                    @upload-files="uploadFiles"
                    @insert-menu="editorTools?.openInsertMenu()"
                    @replace-image="prepareImageReplacement"
                    @recognize-image="recognizeInline"
                    :generation="editorGeneration"
                    :kind="documentEditingEnabled ? editorKind : 'source'"
                    :visible="mode !== 'preview'"
                    @fallback="reason=>{editorKind='source';editorHint=reason}"
                    @source="switchEditing('source',$event)"
                    @composing="editorComposing=$event"
                    ref="editorRef"
                    v-model="draft"
                    :read-only="
                      !draftIdentityReady || noteOpening || editorTransfer || draftLoading || draftBusy || !!recoveryDraft
                    "
                    :key="`${note.id}:${editorGeneration}`"
                    :initial-line="
                      noteLine || (note.id === initialNoteId ? initialLine : undefined)
                    "
                    :show-line-numbers="showLineNumbers"
                    :wrap="editorPreferences.wrap"
                    @line-change="mode !== 'preview' && (articleLine = $event)"
                    @state-change="editorState = $event"
                  />
                </section>
                <section v-if="mode !== 'edit'" class="preview-panel">
                  <SelectionNotes ref="selectionNotes" v-if="mode==='preview'" :key="note.id" :source="note.id" :source-version="note.updatedAt" :title="note.title" :target="previewRef" />
                  <div class="panel-label">预览 <Icon name="eye" :size="16" /></div>
                  <div
                    ref="previewRef"
                    class="markdown"
                    v-html="preview"
                    @click="clickPreview"
                    @scroll.passive="trackPreview"
                  ></div>
                </section>
              </div>
            </div>
            <aside v-if="!outlineUsesPopup && outlineDocked" id="document-outline" class="document-outline">
              <SidebarResizer
                v-model="outlineWidth"
                side="right"
                :min="200"
                :max="420"
                :default-size="228"
                label="调整章节目录宽度"
                controls="document-outline"
                @commit="saveOutlineWidth"
              />
              <DocumentOutline
                v-model:collapsed="collapsedOutline"
                :headings="normalOutline"
                :active-line="activeHeading"
                @select="goToHeading"
              />
            </aside>
          </div>
        </template>
        <input
          ref="uploadInput"
          type="file"
          :accept="attachmentAccept" multiple
          :disabled="uploadBusy"
          hidden
          @change="upload"
        />
      </section>
      <OfficeFileView v-if="panel === 'office' && activeOffice" :key="activeOffice.id" ref="officeView" :doc="activeOffice" :initial-page="officeCitation?.id===activeOffice.id?officeCitation.page:1" @close="closeOffice" @saved="run(refresh)" />
      <section v-if="panel === 'empty'" class="utility-view workspace-empty">
        <LoadingState v-if="noteOpening || (!treeLoaded && treeRefreshing)" variant="document" :label="noteOpening ? '正在打开笔记…' : '正在准备工作区…'" />
        <div v-else-if="!treeLoaded" class="utility-empty">
          <Icon name="folder" :size="36" />
          <h1>暂时无法打开目录</h1>
          <p>请检查连接后重新尝试。</p>
          <AButton type="primary" @click="run(refresh)">重试连接</AButton>
        </div>
        <NotebookHome
          v-else
          @ask="showAssistant"
          :recent-visits="recentVisits"
          @task="(id,list)=>openTaskTarget({task:id,list})"
          @today="goApp({app:'to-doo',appSection:'tasks',taskFilter:'today'})"
          :roots="tree"
          :entries="flat"
          :favorites="favoriteIds"
          :favorite-busy="favoriteBusy"
          :uploading="!!libraryUpload"
          :quick-busy="quickBusy"
          @select="select"
          @favorite="run(() => toggleFavorite($event))"
          @collection="showCollection"
          @quick="quickNote"
          @upload="pickLibraryFiles('files')"
          @import="openImport"
          @create="create($event, '')"
        />
      </section>
      <section v-else-if="panel === 'folder' && folder" :key="folder" class="folder-view"
        @pointerdown="libraryPointerDown" @keydown="libraryOrderKey">
        <header class="folder-header">
          <FolderNavigation
            v-model="folderFilter"
            :folder="folder"
            :can-filter="!!folderEntries.length"
            @root="browseRoot"
            @folder="select"
          >
            <select v-model="folderSort" aria-label="文件夹排序" class="folder-sort">
              <option value="manual">手动排序</option>
              <option value="name-asc">名称升序</option>
              <option value="name-desc">名称降序</option>
              <option value="modified-desc">最近修改</option>
              <option value="modified-asc">最早修改</option>
            </select>
          </FolderNavigation>
          <div class="folder-title-row">
            <div class="folder-heading">
              <h1>{{ folder.split('/').at(-1) }}</h1>
              <p v-if="folderFilter.trim()" class="folder-info" role="status">
                匹配 {{ filteredEntries.length }} 项，共 {{ folderEntries.length }} 项
              </p>
              <p v-else class="folder-info">
                {{ folderEntries.filter((x) => x.type === 'folder').length }} 个文件夹 ·
                {{ folderEntries.filter((x) => x.type === 'note').length }} 篇笔记 ·
                {{ folderEntries.filter((x) => x.type === 'file' || x.type === 'office').length }} 个文件
              </p>
            </div>
            <div class="folder-actions">
              <AButton type="primary" @click="create('note')"
                ><template #icon><Icon name="plus" :size="16" /></template>新建笔记</AButton
              >
              <AButton @click="create('folder')"
                ><template #icon><Icon name="plus" /></template>新建文件夹</AButton
              >
              <AButton.Group role="group" aria-label="上传">
                <AButton :disabled="!!libraryUpload" @click="pickLibraryFiles('files')">
                  <template #icon><Icon name="upload" /></template>上传文件
                </AButton>
                <ADropdown v-model:open="uploadMenuOpen" :trigger="['click']" placement="bottomRight">
                  <AButton
                    class="folder-upload-toggle"
                    aria-label="更多上传选项"
                    aria-haspopup="menu"
                    :aria-expanded="uploadMenuOpen"
                    :disabled="!!libraryUpload"
                  >
                    <template #icon><Icon name="chevron" /></template>
                  </AButton>
                  <template #overlay>
                    <AMenu :selectable="false">
                      <AMenuItem key="folder" @click="pickLibraryFiles('folder')">上传文件夹</AMenuItem>
                    </AMenu>
                  </template>
                </ADropdown>
              </AButton.Group>
            </div>
          </div>
        </header>
        <div class="folder-view-options">
          <label>视图
            <select v-model="folderMode" class="folder-sort" aria-label="文件夹视图" @change="rememberFolderMode">
              <option value="files">全部文件</option>
              <option value="table">笔记表格</option>
              <option value="cards">笔记卡片</option>
              <option value="board">笔记看板</option>
              <option value="calendar">笔记日历</option>
            </select>
          </label>
          <AButton v-if="!/^((90-Archive|99-System)(\/|$))/.test(folder)" type="text" @click="publishFolder=folder">
            <template #icon><Icon name="share" :size="15" /></template>发布目录资源
          </AButton>
        </div>
        <StructuredNotes v-if="folderMode!=='files'" :key="folderModeKey" :preferences-key="folderModeKey" :entries="sortedFolderEntries" :filter="folderFilter" :mode="folderMode" :scope="draftScope" @open="select($event)" @saved="run(refresh)" />
        <table v-else-if="filteredEntries.length" class="folder-table">
          <thead>
            <tr>
              <th :aria-sort="folderSort === 'name-asc' ? 'ascending' : folderSort === 'name-desc' ? 'descending' : undefined">名称</th>
              <th>类型</th>
              <th :aria-sort="folderSort === 'modified-asc' ? 'ascending' : folderSort === 'modified-desc' ? 'descending' : undefined">修改时间</th>
              <th class="folder-entry-actions"><span class="sr-only">操作</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="entry in filteredEntries"
              :key="entry.path"
              :data-library-path="entry.path"
              :class="{ 'menu-open': treeMenuPath === entry.path }"
              @contextmenu.prevent.stop="showTreeMenu(entry, $event)"
              @keydown="folderRowKey(entry, $event)"
            >
              <td>
                <button type="button" class="folder-entry-open" :title="entry.name" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" @click="select(entry)">
                  <Icon class="row-drag-icon" :name="entry.type === 'folder' ? 'folder' : entry.documentType==='mindmap'?'graph':entry.documentType==='flowchart'?'code':entry.documentType==='whiteboard'?'whiteboard':'file'" :size="23" /><span>{{
                    entry.name
                  }}</span>
                </button>
                <time v-if="entry.updatedAt && folderSort.startsWith('modified')" class="folder-entry-compact-time" :datetime="entry.updatedAt">
                  {{ new Date(entry.updatedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' }) }}
                </time>
              </td>
              <td>{{ entry.type === 'folder' ? '文件夹' : entry.type === 'office' ? officeLabels[entry.fileType] : entry.type === 'file' ? (/\.([^.]+)$/.exec(entry.name)?.[1]?.toUpperCase() || '文件') : entry.documentType==='mindmap'?'脑图':entry.documentType==='flowchart'?'流程图':entry.documentType==='whiteboard'?'白板':'Markdown' }}</td>
              <td :title="entry.path">
                {{
                  entry.updatedAt
                    ? new Date(entry.updatedAt).toLocaleString('zh-CN', {
                        timeZone: 'Asia/Shanghai',
                      })
                    : '—'
                }}
              </td>
              <td class="folder-entry-actions">
                <button
                  type="button"
                  class="folder-entry-more"
                  :aria-label="`${entry.name} 的更多操作`"
                  aria-haspopup="menu"
                  :aria-expanded="treeMenuPath === entry.path"
                  :aria-controls="treeMenuPath === entry.path ? 'tree-context-menu' : undefined"
                  @click.stop="showTreeMenu(entry, $event)"
                >
                  <Icon name="more" :size="18" />
                </button>
              </td>
            </tr>
          </tbody>
        </table>
        <div v-else-if="folderEntries.length" class="folder-empty">
          <Icon name="search" :size="32" />
          <p>当前文件夹没有匹配项</p>
          <AButton @click="folderFilter = ''">显示全部内容</AButton>
        </div>
        <div v-else class="folder-empty" :data-library-folder="folder">
          <Icon name="folder" :size="40" />
          <p>这个文件夹为空</p>
        </div>
      </section>
      <AppsWorkspace
        v-else-if="panel === 'apps'"
        ref="appsRef"
        :refresh-tree="refreshStudioTree"
        :draft-scope="draftScope"
        :location="appsLocation" :note-id="note?.id" :origin-label="appOriginLabel" :media-source="mediaSource"
        @insert="insertRecognition"
        @task-drafts="prepareTaskDrafts"
        :launch="assistantLaunch"
        @go="goApp" @locate="locateInApp"
        @cite="openAiCitation" @organize="organizeAiNote" @move="reviewAiMove"
        :app="appsApp"
        :section="appsSection"
        :tree="tree"
        :model="blogModel"
        :selection="toDooSelection"
        @navigate="navigateApp"
        @return-app="returnFromApp"
        @menu-select="drawer = false"
        @settings="settings"
        @quick="quickCommand"
        @clip="clip=>{incomingClip=clip;openWebCapture()}"
        @ask="request=>goApp({app:'assistant'},request)"
        @open-mcp-settings="settings('mcp')"
        @open-file="openOfficePage"
        @open-note="openBlogNote"
        @note-created="run(refresh)"
        @refresh="run(refresh)"
      />
      <TrashWorkspace
        v-else-if="panel === 'trash'"
        @open-note="openNote"
        @changed="run(refresh)"
        @back="backFromSettings"
      />
      <SettingsWorkspace
        v-else-if="panel === 'settings'"
        ref="settingsRef" :library-tab="libraryTab" @update:library-tab="selectLibraryTab"
        @open-file="openOfficePage" @recognize="recognizeMedia"
        :section="activeSetting" :conflict-id="conflictId" :back-label="settingsReturnLabel"
        @open-thread="id=>goApp({app:'assistant'},{threadId:id,job:'ask',question:'',noteIds:[]})"
        @sync-settings="goApp({tool:'sync'})"
        @settings="settings"
        :username="props.username"
        @changed="run(refresh)"
        @back="returnSettings"
        @logout="logout"
        @open-note="openNote"
      />
    </main>
    <TreeContextMenu
      ref="treeMenu"
      v-model:path="treeMenuPath"
      :favorite-ids="favoriteIds"
      :favorite-busy="favoriteBusy"
      @action="treeAction"
    />
    <input ref="libraryFilesInput" type="file" multiple hidden aria-label="选择要上传的文件" @change="uploadLibraryFiles" />
    <input ref="libraryFolderInput" type="file" multiple webkitdirectory hidden aria-label="选择要上传的文件夹" @change="uploadLibraryFiles" />
    <NModal
      :show="!!libraryFileAction"
      preset="card"
      class="dialog-card"
      :class="{ 'move-dialog': libraryFileAction?.kind === 'move' }"
      :title="libraryFileAction?.kind === 'move' ? (libraryFileAction.entry.type === 'folder' ? '重命名或移动文件夹' : '重命名或移动文件') : '文件移入回收站？'"
      :aria-label="libraryFileAction?.kind === 'move' ? (libraryFileAction.entry.type === 'folder' ? '重命名或移动文件夹' : '重命名或移动文件') : '文件移入回收站？'"
      :mask-closable="!libraryFileBusy"
      :close-on-esc="!libraryFileBusy"
      :closable="!libraryFileBusy"
      @update:show="libraryFileAction = undefined"
    >
      <form v-if="libraryFileAction" id="library-file-action" @submit.prevent="applyLibraryFileAction">
        <MoveLocationFields
          v-if="libraryFileAction.kind === 'move'"
          v-model:folder="libraryFileAction.folder"
          v-model:name="libraryFileAction.name"
          v-model:update-references="updateLibraryReferences"
          :path="libraryFileAction.entry.path"
          :subtree="libraryFileAction.entry.type === 'folder'"
          :folders="libraryFileAction.entry.type === 'folder'
            ? folders.filter(({ value }) => value !== libraryFileAction?.entry.path && !value.startsWith(libraryFileAction?.entry.path + '/'))
            : folders"
          :busy="libraryFileBusy"
          @ready="libraryReferencesReady = $event"
        />
        <p v-else>{{ libraryFileAction.entry.path }}</p>
        <AAlert v-if="libraryFileError" type="error" role="alert">
          <template #message>
            <span style="overflow-wrap: anywhere">{{ libraryFileError }}</span>
            <a v-if="libraryReferenceHref" :href="libraryReferenceHref" target="_blank" rel="noopener noreferrer">打开出错笔记</a>
          </template>
        </AAlert>
      </form>
      <template #footer>
        <div v-if="libraryFileAction" class="dialog-actions">
          <AButton :disabled="libraryFileBusy" @click="libraryFileAction = undefined">取消</AButton>
          <AButton type="primary" :danger="libraryFileAction.kind === 'delete'" :loading="libraryFileBusy"
            :disabled="libraryFileAction.kind === 'move' && (!libraryReferencesReady || !libraryFileAction.name.trim())"
            form="library-file-action" html-type="submit">
            {{ libraryFileAction.kind === 'move' ? '保存位置' : '移入回收站' }}
          </AButton>
        </div>
      </template>
    </NModal>
    <NoteMoveDialog
      v-model:show="moveOpen"
      :suggested-folder="moveSuggestion"
      :note-id="moveTarget?.id"
      :relative-path="moveTarget?.relativePath"
      :modified-at="moveTarget?.modifiedAt"
      :folders="folders"
      @moved="moved"
    />
    <NoteCopyDialog v-model:show="copyOpen" :note-id="copyTarget?.id" :relative-path="copyTarget?.path" :folders="folders" @copied="copied" />
    <ToDooCaptureDialog v-model:open="toDooCaptureOpen" :busy="toDooCaptureBusy">
      <form v-if="capturedTask" :id="toDooCaptureFormId" class="to-doo-capture-form" @submit.prevent="saveCapturedTask">
        <label>任务标题<AInput v-model:value="capturedTask.title" aria-label="任务标题" :maxlength="256" :disabled="toDooCaptureBusy || !!capturePending" /></label>
        <label>目标或清单<ToDooListTreeSelect :lists="captureLists" :allow-create="false"
          :value="capturedList === 'inbox' ? null : capturedList" @change="capturedList = $event ?? 'inbox'"
          aria-label="目标或清单" :disabled="toDooCaptureBusy || !!capturePending" /></label>
        <label>行动说明<AInput.TextArea v-model:value="capturedTask.description" aria-label="行动说明" :auto-size="{minRows:3,maxRows:10}" :disabled="toDooCaptureBusy || !!capturePending" /></label>
        <p class="muted">{{ capturedTask.source?.draft ? '来源包含尚未保存的笔记内容，将保留本次引用快照，笔记仍由你手动保存。' : '任务将关联这篇资料，原文与勾选状态保持不变。' }}</p>
        <AAlert v-if="toDooCaptureError" type="error" :message="toDooCaptureError" role="alert" />
        <p v-if="capturePending && !toDooCaptureBusy" role="status">提交结果待核对。重试会使用原内容，也可以稍后从这篇资料继续。</p>
      </form>
      <template #actions>
        <div v-if="capturedTask" class="dialog-actions todo-capture-actions">
          <AButton html-type="button" :disabled="toDooCaptureBusy" @click="toDooCaptureOpen = false">
            {{ capturePending && !toDooCaptureBusy ? '稍后处理' : '取消' }}
          </AButton>
          <AButton
            :form="toDooCaptureFormId"
            type="primary"
            html-type="submit"
            :loading="toDooCaptureBusy"
            :disabled="toDooCaptureBusy || !captureDataset || !capturedTask.title.trim()"
          >
            {{ capturePending && !toDooCaptureBusy ? '重试原提交' : '创建任务' }}
          </AButton>
        </div>
      </template>
    </ToDooCaptureDialog>
    <NModal
      v-model:show="importOpen"
      preset="card"
      class="dialog-card"
      title="导入 Markdown"
      aria-label="导入 Markdown"
      :mask-closable="!importBusy && !batchImportBusy"
      :close-on-esc="!importBusy && !batchImportBusy"
      :closable="!importBusy && !batchImportBusy"
    >
      <div class="import-mode-switch" role="group" aria-label="导入方式">
        <AButton size="small" :type="importMode === 'single' ? 'primary' : 'default'"
          :aria-pressed="importMode === 'single'" aria-controls="single-note-import"
          :disabled="importBusy || batchImportBusy" @click="importMode = 'single'">单个 Markdown</AButton>
        <AButton size="small" :type="importMode === 'batch' ? 'primary' : 'default'"
          :aria-pressed="importMode === 'batch'" aria-controls="batch-note-import"
          :disabled="importBusy || batchImportBusy" @click="importMode = 'batch'">批量导入文件或目录</AButton>
      </div>
      <div v-show="importMode === 'single'" id="single-note-import">
        <label for="note-import-directory">导入目录</label>
        <DirectoryTreeSelect
          id="note-import-directory"
          v-model:value="importFolder"
          label="导入目录"
          :disabled="importBusy || batchImportBusy"
          :folders="[
            ...folders,
            ...(!folders.some((item) => item.value === '40-Resources')
              ? [{ label: '40-Resources（导入时创建）', value: '40-Resources' }]
              : []),
          ]"
        />
        <SetupImport :destination="importFolder" @busy="importBusy = $event" @imported="imported" />
      </div>
      <div v-show="importMode === 'batch'" id="batch-note-import">
        <TransferPanel
          inline
          :folder-path="importFolder"
          :show-export="false"
          @busy="batchImportBusy = $event"
          @changed="run(refresh)"
          @open-note="
            (id) => {
              importOpen = false;
              run(() => openNote(id));
            }
          "
        />
      </div>
      <template #footer>
        <div class="dialog-actions">
          <AButton :disabled="importBusy || batchImportBusy" @click="importOpen = false">完成</AButton>
        </div>
      </template>
    </NModal>
    <WebCaptureDialog
      v-if="webCaptureOpen"
       :initial="incomingClip"
      :entries="flat" :active="note?.id" :dirty="dirty"
      @ask="clip=>{webCaptureOpen=false;incomingClip=undefined;goApp({app:'assistant'},{job:'ask',question:'',noteIds:[],excerpt:{title:clip.title.trim().slice(0,180)||'网页摘录',text:clip.markdown,location:clip.sourceUrl.split(/[?#]/)[0].slice(0,220)}})}"
      @close="webCaptureOpen = false; incomingClip=undefined"
      @saved="webCaptureSaved"
    />
    <ToDooReminderCards
      :show-missed-summary="activeAppMenu?.id !== 'to-doo'"
      @open="openReminderTarget"
      @consume-link="consumeReminderLink"
    />
    <Transition name="toast">
      <div v-if="notice" class="toast" role="status">
        <Icon name="check" :size="18" />{{ notice }}
      </div>
    </Transition>
    <NModal
      :show="!!conflict"
      preset="card"
      class="dialog-card"
      title="原文件已更新"
      :mask-closable="false"
      :on-close="() => (conflict = undefined)"
      ><AAlert v-if="dialogError" type="error" :message="dialogError" role="alert" /><template
        v-if="conflict"
        ><p>这篇笔记在其他地方被修改，是否覆盖最新版本？</p>
        <div class="version-box">
          <div>
            <span>打开时的版本</span><time>{{ time(conflict.opened) }}</time>
          </div>
          <div>
            <span>当前文件版本</span><time>{{ time(conflict.version) }}</time>
          </div>
        </div>
        <p class="muted">取消后会保留当前编辑内容。</p>
        <template v-if="!conflict.revisionId && noteInfo?.editorMode==='full' && !primaryDiagram">
          <AButton v-if="!mergeTarget" @click="compareConflict">逐段比较与合并</AButton>
          <MergeNote v-else :local="draft" :remote="mergeTarget.content" :title="mergeTarget.title" @apply="applyMerge" />
        </template>
        <div class="dialog-actions">
          <AButton @click="conflict = undefined">取消</AButton
          ><AButton @click="viewLatest">查看最新版本</AButton
          ><AButton danger :loading="busy" @click="confirmConflict">确定覆盖</AButton>
        </div></template
      ></NModal
    >
    <NModal v-model:show="latestOpen" preset="card" class="dialog-card" title="最新已保存原文">
      <pre class="latest-source">{{ latest }}</pre>
    </NModal>
    <NModal v-model:show="imageSourceOpen" preset="card" title="选择要识别的图片" class="dialog-card" aria-label="选择要识别的图片">
      <div class="image-pick">
       <button v-for="asset in noteImages" type="button" :key="asset.id" @click="recognizeMedia({path:asset.relativePath,assetId:asset.id,noteId:note?.id,name:asset.name||asset.relativePath})">
         <img loading="lazy" :src="'/api/assets/'+asset.id" alt=""/><span>{{asset.name||asset.relativePath}}</span>
       </button>
      </div>
    </NModal>
    <ShareDialog v-model:show="shareOpen" :title="shareContext?.title || ''" :status="share" :diagram-document="!!primaryDiagram" :has-diagram="shareHasDiagram" :busy="shareBusy" :error="dialogError" @action="shareAction" />
    <NModal v-model:show="ruleManager" class="dialog-card period-rules" preset="card" title="管理周期规则" aria-label="管理周期规则">
      <nav class="period-choices" aria-label="自动创建周期">
        <button v-for="key in (['daily','weekly','monthly'] as const)" :key="key" type="button"
          :aria-pressed="rulePeriod===key" @click="managePeriod(key)">{{tpl.templates[key].name}}</button>
      </nav>
      <p role="status">{{tpl.rules[rulePeriod] ? '已开启 · '+tpl.rules[rulePeriod] : '未开启自动创建'}}</p>
      <label>自动创建目录</label>
      <DirectoryTreeSelect v-model:value="ruleDirectory" :folders="folders" label="自动创建目录"/>
      <p class="muted" v-if="!ruleDirectory">请选择一个子目录保存周期笔记。</p>
      <p class="muted">只在此浏览器、当前账户和知识库生效。{{rulePeriod==='daily'?'每天':rulePeriod==='weekly'?'每周':'每月'}}首次打开工作区时检查本期笔记。已有同名笔记会跳过，使用内置模板，不带任务快照。</p>
      <AAlert v-if="ruleError" type="error" :message="ruleError"/>
      <div class="platform-dialog-actions">
        <button v-if="tpl.rules[rulePeriod]" type="button" class="btn" @click="savePeriod(false)">关闭自动创建</button>
        <button v-if="!tpl.rules[rulePeriod] || ruleDirectory!==tpl.rules[rulePeriod]" :disabled="!ruleDirectory"
          type="button" class="btn primary" @click="savePeriod(true)">{{tpl.rules[rulePeriod]?'保存目录':'开启自动创建'}}</button>
        <button type="button" class="btn" @click="ruleManager=false">完成</button>
      </div>
    </NModal>
    <NModal
      v-model:show="createOpen"
      preset="card"
      class="dialog-card"
      :title="createKind === 'whiteboard' ? '新建白板' : createKind === 'mindmap' ? '新建脑图' : createKind === 'flowchart' ? '新建流程图' : createKind === 'note' ? '新建笔记' : '新建文件夹'"
      :aria-label="createKind === 'whiteboard' ? '新建白板' : createKind === 'mindmap' ? '新建脑图' : createKind === 'flowchart' ? '新建流程图' : createKind === 'note' ? '新建笔记' : '新建文件夹'"
      :mask-closable="!createBusy && !inboxBusy"
      :close-on-esc="!createBusy && !inboxBusy"
      :closable="!createBusy && !inboxBusy"
      ><form :aria-busy="createBusy || inboxBusy" @submit.prevent="submitCreate">
        <AButton
          v-if="createKind === 'note'"
          type="text"
          :loading="quickBusy"
          :disabled="quickBusy || createBusy || inboxBusy"
          @click="quickNote"
          >快速记录到收集箱</AButton
        >
        <AButton v-if="createKind === 'note'" type="text" :disabled="createBusy || inboxBusy || !!libraryUpload" @click="pickLibraryFiles('files', newFolder)"><Icon name="upload" :size="15" /> 上传文件</AButton>
        <AAlert v-if="dialogError" type="error" :message="dialogError" role="alert" />
        <div v-if="createKind==='note'" class="template-options">
          <label>笔记模板
            <select aria-label="笔记模板" :value="tpl.kind" :disabled="createBusy||inboxBusy" @change="chooseTemplate(($event.target as HTMLSelectElement).value)">
              <option v-for="(item,key) in tpl.templates" :key="key" :value="key">{{item.name}}</option>
            </select>
          </label>
          <label v-if="tpl.kind!=='blank'">日期
            <input aria-label="模板日期" type="date" min="1000-01-01" max="9999-12-31" :value="tpl.date" :disabled="createBusy" @change="tpl.changeDate(($event.target as HTMLInputElement).value)" />
          </label>
          <template v-if="tpl.kind==='custom'">
            <ASelect v-model:value="tpl.customId" show-search option-filter-prop="label" aria-label="模板来源笔记" :options="tpl.customOptions" :disabled="createBusy"
              :list-height="180" :dropdown-style="{zIndex:3000}" placeholder="搜索模板笔记"/>
            <small v-pre>复制已保存的 Markdown，支持 {{标题}}、{{日期}}、{{星期}}、{{周次}}、{{月份}}。</small>
          </template>
          <label v-if="tpl.kind!=='blank'" class="template-choice"><input v-model="tpl.includeTasks" type="checkbox" :disabled="createBusy||!!tpl.existing"/>带入本期 To Doo 日程、计划、到期和已完成任务快照</label>
          <div v-if="tpl.periodName" class="template-period">
            <span>{{tpl.automatic ? '已启用自动创建 · '+tpl.automatic : '仅创建本次笔记'}}</span>
            <AButton size="small" type="link" :disabled="createBusy" @click="managePeriod(tpl.kind as Period)">管理周期规则</AButton>
          </div>
        </div>
        <label>所在目录</label
        ><DirectoryTreeSelect
          v-model:value="newFolder"
          :folders="folders"
          label="所在目录"
          :disabled="createBusy || inboxBusy"
        />
        <template v-if="createKind === 'folder' && !newFolder">
          <label for="root-folder-purpose">分类用途</label>
          <ASelect
            id="root-folder-purpose"
            aria-label="分类用途"
            style="width: 100%"
            :value="
              rootFolderPurposes.some((purpose) => purpose.value === newName) ? newName : undefined
            "
            :options="rootFolderPurposes"
            :dropdown-style="{ zIndex: 3000 }"
            :disabled="createBusy || inboxBusy"
            placeholder="选择文件夹用途"
            @change="(value) => (newName = String(value))"
          />
        </template>
        <label>{{ createKind !== 'folder' ? '文件名' : '文件夹名' }}</label
        ><AInput
          v-model:value="newName"
          :readonly="createKind==='note'&&!!tpl.periodName"
          :disabled="createBusy || inboxBusy"
          autofocus
          :aria-label="createKind !== 'folder' ? '文件名' : '文件夹名'"
          :placeholder="
            createKind !== 'folder'
              ? '例如：新的想法.md'
              : !newFolder
                ? '选择上方用途后自动填写'
                : '例如：读书笔记'
          "
        />
        <div v-if="createKind==='note'&&tpl.kind!=='blank'&&!tpl.existing" class="template-preview">
          <AButton size="small" :loading="tpl.previewBusy" :disabled="createBusy||!newName.trim()||!tpl.date||(tpl.kind==='custom'&&!tpl.customId)" @click="tpl.showPreview()">
            {{tpl.preview?'刷新预览':'预览笔记'}}
          </AButton>
          <AButton v-if="tpl.preview" size="small" type="text" :disabled="createBusy" @click="tpl.clearPreview()">关闭预览</AButton>
          <p v-if="tpl.previewError" role="alert">{{tpl.previewError}}</p>
          <pre v-if="tpl.preview" aria-label="新笔记预览">{{tpl.preview}}</pre>
        </div>
        <p v-if="createKind==='note'&&tpl.existing" class="muted">本期笔记已存在，直接打开会保留原文。</p>
        <p v-if="['whiteboard','mindmap','flowchart'].includes(createKind)" class="muted">源与 PNG 预览完整保存后创建 Markdown 图形文档，默认私有。</p>
        <div v-if="unfinishedCreation" class="unfinished-creation" role="status">
          <p class="unfinished-creation-path">未完成的图形：<span>{{ unfinishedCreation.path }}</span></p>
          <div class="platform-dialog-actions">
            <button type="button" class="btn primary" :disabled="createBusy || inboxBusy" @click="resumeCreation">恢复未完成图形</button>
            <button type="button" class="btn" :disabled="createBusy || inboxBusy" @click="cancelUnfinishedCreation">取消未完成图形</button>
          </div>
        </div>
        <p v-else-if="createKind === 'note' || createKind === 'folder'" class="muted">
          {{
            !newFolder
              ? createKind === 'note'
                ? '根目录仅支持 README.md；普通笔记可放入收集箱，填写的文件名会保留。'
                : '先按用途选择分类，文件夹名会自动填写。'
              : createKind === 'note'
                ? '创建后保存为真实 Markdown 文件，默认私有。'
                : '在所选目录中创建子文件夹。'
          }}
        </p>
        <AButton
          v-if="createKind === 'note' && !newFolder"
          :loading="inboxBusy"
          :disabled="inboxBusy || createBusy || quickBusy"
          @click="prepareInbox"
          >{{ inboxAvailable ? '使用收集箱并继续' : '创建收集箱并继续' }}</AButton
        >
        <div class="dialog-actions">
          <AButton :disabled="createBusy || inboxBusy" @click="createOpen = false">取消</AButton
          ><AButton
            html-type="submit"
            type="primary"
            :aria-label="createKind==='note'&&tpl.existing?'打开本期笔记':'创建'"
            :loading="createBusy"
            :disabled="
              createBusy ||
              tpl.previewBusy ||
              inboxBusy ||
              !newName.trim() ||
              (createKind==='note' && ((!tpl.date&&tpl.kind!=='blank')||(tpl.kind==='custom'&&!tpl.customId))) ||
              rootNoteNeedsFolder ||
              rootFolderNeedsPurpose
            "
            >{{createKind==='note'&&tpl.existing?'打开本期笔记':'创建'}}</AButton
          >
        </div>
      </form></NModal
    >
    <NModal
      v-model:show="leaveOpen"
      preset="card"
      class="dialog-card"
      title="当前笔记尚未保存"
      :mask-closable="false"
      ><AAlert v-if="dialogError" type="error" :message="dialogError" role="alert" />
      <p>离开前，请选择如何处理当前编辑内容。</p>
      <div class="dialog-actions">
        <AButton @click="leave('cancel')">取消</AButton
        ><AButton @click="leave('discard')">放弃修改</AButton
        ><AButton type="primary" :loading="busy" :disabled="busy" @click="leave('save')"
          >保存并继续</AButton
        >
      </div></NModal
    >
    <NModal
      :show="!!folderDeleteTarget"
      preset="card"
      class="dialog-card"
      title="文件夹移入回收站？"
      :mask-closable="false"
      :closable="!folderDeleteBusy && !folderDeleteUncertain"
      :close-on-esc="!folderDeleteBusy && !folderDeleteUncertain"
      @update:show="
        (value) => {
          if (!value && !folderDeleteBusy && !folderDeleteUncertain) folderDeleteTarget = undefined;
        }
      "
    >
      <AAlert v-if="dialogError" type="error" :message="dialogError" role="alert" />
      <p class="tree-delete-path">{{ folderDeleteTarget?.path }}</p>
      <p>
        文件夹及其中的笔记、附件和子文件夹将一起移入回收站，可整体恢复。相关笔记的分享链接立即失效。
      </p>
      <p v-if="folderDeleteUncertain">操作结果尚未确认，请按原请求核对结果。</p>
      <div class="dialog-actions">
        <AButton
          v-if="!folderDeleteUncertain"
          :disabled="folderDeleteBusy"
          @click="folderDeleteTarget = undefined"
          >取消</AButton
        >
        <AButton
          danger
          type="primary"
          :loading="folderDeleteBusy"
          :disabled="folderDeleteBusy"
          @click="removeFolder"
          >{{ folderDeleteUncertain ? '核对删除结果' : '移入回收站' }}</AButton
        >
      </div>
    </NModal>
    <NModal v-model:show="deleteOpen" preset="card" class="dialog-card" title="移入回收站？"
      ><AAlert v-if="dialogError" type="error" :message="dialogError" role="alert" />
      <p class="tree-delete-path">{{ deleteTarget?.relativePath }}</p>
      <p>
        已保存原文将移入回收站，分享立即失效。{{
          dirty && note?.id === deleteTarget?.id ? '当前未保存输入将被放弃。' : ''
        }}
      </p>
      <div class="dialog-actions">
        <AButton @click="deleteOpen = false">取消</AButton
        ><AButton v-if="pendingDelete" @click="run(checkDelete)">核对删除结果</AButton
        ><AButton v-else danger type="primary" @click="removeNote">移入回收站</AButton>
      </div></NModal
    >
    <NoteHistoryDialog v-if="revisionsOpen && note" ref="noteHistoryRef" v-model:show="revisionsOpen"
      :note-id="note.id" :title="note.title" :current-modified-at="note.modifiedAt"
      :current-content="noteInfo?.editorMode === 'full'  ? savedContent : undefined"
      :dirty="dirty" :busy="busy || leaveOpen" :error="dialogError"
      :save-pending="!!pendingSave" :save-pending-restore="!!pendingSave?.revisionId"
      :baseline-stale="staleHistoryBase?.noteId === note.id && staleHistoryBase?.modifiedAt === note.modifiedAt"
      @check-save="run(async () => { await checkSave(); })" @restore="restoreRevision" />
    <DiagramDocumentWorkspace ref="embeddedPrimaryRef" v-if="embeddedPrimaryId" :key="'embedded-primary-'+embeddedPrimaryId" :note-id="embeddedPrimaryId" embedded :draft-scope="draftScope" :autosave-paused="revisionsOpen || leaveOpen" @close="embeddedPrimaryId=undefined"/>
    <SettingsOverlay v-model:show="boardPickerOpen" title="插入白板" description="引用已有白板，或创建一块新的画布。" icon="whiteboard" :busy="boardCreating" :width="560">
      <div class="whiteboard-picker"><button v-for="board in flat.filter(item=>item.documentType==='whiteboard')" :key="board.id" type="button" @click="insertBoard(board.id!)"><Icon name="whiteboard" :size="18"/><span>{{board.name}}<small>{{board.path}}</small></span><Icon name="chevron" :size="15"/></button><p v-if="!flat.some(item=>item.documentType==='whiteboard')" class="muted">还没有白板，可以先创建一个。</p></div>
      <template #footer="{close}"><AButton :disabled="boardCreating" @click="close">取消</AButton><AButton type="primary" :loading="boardCreating" @click="createInlineBoard">新建并插入白板</AButton></template>
    </SettingsOverlay>
  </div>
  <NModal :show="!!browserMediaPersistence" preset="card" class="dialog-card" title="保存临时媒体后导出" :mask-closable="!browserMediaBusy" :close-on-esc="!browserMediaBusy" :closable="!browserMediaBusy" @update:show="browserMediaPersistence=undefined">
      <p>正文包含仅当前浏览器可读取的临时媒体。保存媒体会上传附件、更新正文链接并保存笔记，然后重新导出。</p>
      <p v-if="dirty">请先保存当前正文，再继续此操作。</p>
      <div class="dialog-actions"><AButton :disabled="browserMediaBusy" @click="browserMediaPersistence=undefined">取消</AButton><AButton type="primary" :loading="browserMediaBusy" :disabled="dirty" @click="persistPortableBrowserMedia">保存媒体并导出</AButton></div>
  </NModal>
</template>
<style scoped>
.unfinished-creation {
  margin-block: 14px;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--ui-radius, 8px);
  background: var(--surface);
}
.unfinished-creation-path {
  margin: 0 0 12px;
  line-height: 1.7;
  overflow-wrap: anywhere;
}

.main-content {
  position: relative;
}
.workspace-load-progress {
  position: absolute;
  inset: 0 0 auto;
  z-index: 12;
  display: flex;
  justify-content: flex-end;
  overflow: hidden;
  padding: 8px 12px;
  pointer-events: none;
  animation: pending-appear var(--motion-base, 180ms) ease 120ms backwards;
}
.workspace-load-progress::before {
  content: '';
  position: absolute;
  inset: 0 auto auto 0;
  width: 35%;
  height: 2px;
  background: var(--blue);
  animation: pending-progress 1.4s ease-in-out infinite;
}
.workspace-load-progress > .loading-state {
  padding: 7px 11px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--panel, #fff);
  box-shadow: 0 3px 12px #00000008;
}
.tree-load-error {
  padding: 12px 16px;
}
.workspace-empty > .loading-state {
  width: 100%;
}
.loading-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  margin-right: 6px;
  vertical-align: middle;
  border-radius: 50%;
  background: var(--blue);
  animation: pending-appear 1s ease-in-out infinite alternate;
}
.tree-heading .icon-button[aria-busy='true'] > svg {
  animation: refresh-turn 1s linear infinite;
}
.scrim-enter-active,
.scrim-leave-active {
  transition: opacity var(--motion-base, 180ms) ease;
}
.scrim-enter-from,
.scrim-leave-to {
  opacity: 0;
}
.scrim-leave-active {
  pointer-events: none;
}
@keyframes pending-appear {
  from { opacity: 0.25; }
  to { opacity: 1; }
}
@keyframes pending-progress {
  from { transform: translateX(-100%); }
  to { transform: translateX(390%); }
}
@keyframes refresh-turn {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .workspace-load-progress::before {
    animation: none;
    width: 100%;
  }
}
</style>
