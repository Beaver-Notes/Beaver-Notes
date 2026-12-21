import { computed, reactive, ref, shallowRef, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useAudioRecorder } from '@/composable/useAudioRecorder';
import { useGroupTooltip } from '@/composable/groupTooltip';
import { useUiState } from '@/composable/useUiState';
import { useNoteStore } from '@/store/note';
import { useEditorImage } from '@/utils/assets/editor-image';
import { useDialog } from '@/lib/dialog';
import { useTranslations } from '@/composable/useTranslations';
import { useToolbarConfig } from '@/composable/useToolbarConfig';
import { backend, path } from '@/lib/tauri-bridge';

import { moveTableColumn, moveTableRow } from '@tiptap/pm/tables';
import {
  getIndexCoordinates,
  getTable,
  selectCellsByCoords,
} from '@/lib/tiptap/exts/table/tiptap-table-utils.js';
import { exportHTML } from '@/utils/share/HTML';
import { exportMD } from '@/utils/share/MD';
import { exportBEA } from '@/utils/share/BEA';
import { readNoteContents } from '@/lib/yjs/meta-store.js';
import { exportPDF } from '@/utils/share/PDF';
import {
  getTempSharePath,
  shareFile,
  tryShareOrExport,
} from '@/utils/share/export-helpers';
import { buildWebExportDocument } from '@/utils/share/exportBulk';
import { tiptapToMarkdown, buildFrontmatter } from '@/utils/markdown';
import { getAppDirectory } from '@/lib/native/app';
import {
  readDir,
  readData,
  removePath,
} from '@/lib/native/fs';
import { readExportData } from '@/lib/native/exports';
import { saveDialog } from '@/lib/native/dialog';
import { shareFileViaNative } from '@/lib/native/share';
import mime from 'mime';
import { assetFileName } from '@/utils/assets/storage.js';
import { insertFileBlockOptimistic } from '@/lib/tiptap/exts/create-file-block.js';
import { useSettingsStore } from '@/store/settings';
import { policyState } from '@/store/policy';
import {
  getEffectivePolicyValue,
  policyRestrictionHint,
} from '@/lib/policy-cache';
import { bindGlobalShortcuts } from '@/utils/ui/globalShortcuts.js';

const highlighterColors = [
  'bg-[#DC8D42]/30 dark:bg-[#DC8D42]/40',
  'bg-[#E3B324]/30 dark:bg-[#E3B324]/40',
  'bg-[#4CAF50]/30 dark:bg-[#4CAF50]/40',
  'bg-[#3A8EE6]/30 dark:bg-[#3A8EE6]/40',
  'bg-[#9B5EE6]/30 dark:bg-[#9B5EE6]/40',
  'bg-[#E67EA4]/30 dark:bg-[#E67EA4]/40',
  'bg-[#E75C5C]/30 dark:bg-[#E75C5C]/40',
];

const textColors = [
  '#DC8D42',
  '#E3B324',
  '#4CAF50',
  '#3A8EE6',
  '#9B5EE6',
  '#E67EA4',
  '#E75C5C',
];

function normalizePath(value) {
  return value.replace(/\\/g, '');
}

const inlineFormatItems = [
  { id: 'bold', fmt: 'bold' },
  { id: 'italic', fmt: 'italic' },
  { id: 'underline', fmt: 'underline' },
  { id: 'strikethrough', fmt: 'strikethrough' },
  { id: 'inlineCode', fmt: 'inlineCode' },
];

export function useNoteMenu(props) {
  const { translations } = useTranslations();
  const settings = useSettingsStore();
  const toolbar = useToolbarConfig();
  const visibleItems = toolbar.visibleItems;
  const showCustomizer = ref(false);

  const recorder = useAudioRecorder();
  const isRecording = recorder.isRecording;
  const formattedTime = recorder.formattedTime;

  function toggleRecording() {
    const cursorPos = props.editor?.state?.selection?.from ?? 0;
    recorder.start(props.id, cursorPos);
  }

  const uiState = useUiState();
  const noteStore = useNoteStore();
  const router = useRouter();
  const dialog = useDialog();
  const editorImage = useEditorImage(props.editor);
  useGroupTooltip();

  const isTableActive = computed(
    () => props.editor.isActive('tableCell') || props.editor.isActive('tableHeader')
  );

  const isMobile = backend.isMobileRuntime();
  const actionsDialog = useDialog();

  // Export handlers are async but were fired as bare click callbacks, so the
  // control had no busy state and repeat clicks started overlapping exports.
  const exportRestricted = computed(
    () =>
      getEffectivePolicyValue(policyState.effective, 'security.allowExport') ===
      false
  );
  const exportRestrictedHint = computed(() =>
    exportRestricted.value
      ? policyRestrictionHint(
          policyState.effective,
          'security.allowExport',
          'Export is disabled.'
        )
      : ''
  );
  const busyExports = ref(new Set());
  const actionBusy = computed(() =>
    Object.fromEntries(
      ['bea', 'html', 'markdown', 'pdf'].map((name) => [
        name,
        busyExports.value.has(name),
      ])
    )
  );
  async function withExportFeedback(name, fn) {
    if (exportRestricted.value) {
      actionsDialog.alert({
        title: translations.value.settings?.alertTitle || 'Export unavailable',
        body: exportRestrictedHint.value || 'Export is disabled.',
      });
      return;
    }
    if (busyExports.value.has(name)) return;
    const next = new Set(busyExports.value);
    next.add(name);
    busyExports.value = next;
    try {
      await fn();
    } finally {
      const done = new Set(busyExports.value);
      done.delete(name);
      busyExports.value = done;
    }
  }

  async function handlePdfExport() {
    if (isMobile) {
      const noteName = (props.note?.title || 'Untitled').replace(/[/\\?%*:|"<>]/g, '-');
      const tempPath = await getTempSharePath(`${noteName}.pdf`);
      try {
        await exportPDF(props.id, props.note?.title || '', props.editor, tempPath);
        await shareFileViaNative(tempPath, 'application/pdf');
        try {
          await removePath(tempPath);
        } catch {}
      } catch (error) {
        console.error('[PDF export]', error);
        actionsDialog.alert({
          title: translations.value.settings?.alertTitle || 'Error',
          body: error?.message || translations.value.menu?.exportError || 'Failed to export PDF. Please try again.',
        });
        try {
          await removePath(tempPath);
        } catch {}
      }
      return;
    }

    const noteName = (props.note?.title || 'Untitled').replace(/[/\\?%*:|"<>]/g, '-');
    const { canceled, filePath } = await saveDialog({
      defaultPath: `${noteName}.pdf`,
      filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (canceled || !filePath) return;

    try {
      await exportPDF(props.id, props.note?.title || '', props.editor, filePath);
    } catch (error) {
      console.error('[PDF export]', error);
      actionsDialog.alert({
        title: translations.value.settings?.alertTitle || 'Error',
        body: error?.message || translations.value.menu?.exportError || 'Failed to export PDF. Please try again.',
      });
    }
  }

  async function shareBEA() {
    const noteToExport = noteStore.data[props.id];
    if (!noteToExport) return;

    const appDirectory = await getAppDirectory();
    const encodeAssets = async (sourcePath) => {
      const assets = {};
      try {
        const files = await readDir(sourcePath);
        for (const file of files) {
          const filePath = path.join(sourcePath, file);
          const base64Data = await readExportData(filePath);
          assets[file] = base64Data || '';
        }
      } catch {}
      return assets;
    };

    const assets = {
      notesAssets: await encodeAssets(
        path.join(appDirectory, 'assets', props.id)
      ),
      fileAssets: {},
    };
    // Content lives in per-note Yjs docs; fall back to any in-memory copy.
    const contents = await readNoteContents([props.id]);

    const exportedData = {
      data: {
        id: props.id,
        title: noteToExport.title,
        content: contents[props.id] ?? noteToExport.content,
        isLocked: !!noteToExport.isLocked,
        assets,
        labels: noteToExport.labels || [],
      },
    };

    await shareFile(
      `${props.note?.title || 'Untitled'}.bea`,
      JSON.stringify(exportedData, null, 2),
      mime.getType('json') || 'application/json'
    );
  }

  async function shareHTML() {
    if (isMobile) {
      const html = await buildWebExportDocument(props.editor, {
        mode: 'folder',
        title: props.note?.title || '',
        noteId: props.id,
      });
      return await shareAsZip(html, 'html', props.id);
    }
    const html = await buildWebExportDocument(props.editor, {
      mode: 'self-contained',
      title: props.note?.title || '',
      noteId: props.id,
    });
    return await shareFile(
      `${props.note?.title || 'Untitled'}.html`,
      html,
      mime.getType('html') || 'text/html'
    );
  }

  async function shareMD() {
    const note = noteStore.data[props.id];
    const tiptapJson = props.editor.getJSON();
    const markdownBody = tiptapToMarkdown(tiptapJson, { noteId: props.id });
    const frontmatter = note ? buildFrontmatter(note, '') : '';
    const markdown = frontmatter
      ? `${frontmatter}\n${markdownBody}`
      : markdownBody;
    if (isMobile) {
      return await shareAsZip(markdown, 'md', props.id);
    }
    return await shareFile(
      `${props.note?.title || 'Untitled'}.md`,
      markdown,
      mime.getType('md') || 'text/markdown'
    );
  }

  async function shareAsZip(content, ext, _sourceNoteId) {
    const JSZip = (await import('jszip')).default;
    const zip = new JSZip();
    const safeName = props.note?.title || 'Untitled';
    zip.file(`${safeName}.${ext}`, content);

    const appDir = await getAppDirectory();
    const assetRegex =
      /(assets\/([^/]+)\/([^)]+)|file-assets\/([^/]+)\/([^)]+))/g;
    let match;
    const seen = new Set();
    while ((match = assetRegex.exec(content)) !== null) {
      const [full, , assetNoteId, assetFile, fileAssetNoteId, fileAssetFile] =
        match;
      const zipPath = full;
      if (seen.has(zipPath)) continue;
      seen.add(zipPath);
      const nid = assetNoteId || fileAssetNoteId;
      const fname = assetFile || fileAssetFile;
      const srcPath = path.join(appDir, 'assets', nid, fname);
      try {
        const base64 = await readData(srcPath);
        if (base64) zip.file(zipPath, base64, { base64: true });
      } catch {}
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const zipBuffer = await zipBlob.arrayBuffer();
    const zipName = `${safeName}.zip`;
    return await shareFile(
      zipName,
      new Uint8Array(zipBuffer),
      'application/zip'
    );
  }

  const fmtMap = computed(() => ({
    bold: {
      title: translations.value.menu.bold,
      icon: 'riBold',
      state: 'bold',
      run: () => props.editor.chain().focus().toggleBold().run(),
    },
    italic: {
      title: translations.value.menu.italic,
      icon: 'riItalic',
      state: 'italic',
      run: () => props.editor.chain().focus().toggleItalic().run(),
    },
    underline: {
      title: translations.value.menu.underline,
      icon: 'riUnderline',
      state: 'underline',
      run: () => props.editor.chain().focus().toggleUnderline().run(),
    },
    strikethrough: {
      title: translations.value.menu.strikethrough,
      icon: 'riStrikethrough',
      state: 'strike',
      run: () => props.editor.chain().focus().toggleStrike().run(),
    },
    inlineCode: {
      title: translations.value.menu.inlineCode,
      icon: 'riCodeLine',
      state: 'code',
      run: () => props.editor.chain().focus().toggleCode().run(),
    },
  }));

  const lists = computed(() => [
    {
      name: 'ol',
      title: translations.value.menu.orderedList,
      icon: 'riListOrdered',
      state: 'orderedList',
      run: () => props.editor.chain().focus().toggleOrderedList().run(),
    },
    {
      name: 'ul',
      title: translations.value.menu.bulletList,
      icon: 'riListUnordered',
      state: 'bulletList',
      run: () => props.editor.chain().focus().toggleBulletList().run(),
    },
    {
      name: 'cl',
      title: translations.value.menu.checkList,
      icon: 'riListCheck2',
      state: 'taskList',
      run: () => props.editor.chain().focus().toggleTaskList().run(),
    },
  ]);

  // Drawing blocks are dev-only for now: prod gets an empty list so the
  // toolbar draw button has nothing to bind to.
  const drawActions = computed(() =>
    import.meta.env.DEV
      ? [
          {
            name: 'block',
            title:
              translations.value.menu.insertDrawingBlock ||
              'Insert drawing block',
            description:
              translations.value.menu.insertDrawingBlockDescription ||
              'Create a standalone sketch area inside the note.',
            icon: 'riBrushLine',
            isActive: false,
            handler: () => props.editor.chain().focus().insertPaper().run(),
          },
        ]
      : [],
  );

  // The table the caret sits in, plus the row/column it is in. Null outside one.
  function tableContext() {
    const table = getTable(props.editor);
    if (!table) return null;
    const cell = table.map.findCell(
      props.editor.state.selection.from - table.start,
    );
    return { ...table, row: cell.top, column: cell.left };
  }

  // ponytail: moveTableRow/moveTableColumn are prosemirror-tables commands, not
  // TipTap ones, so they run against the view directly instead of chain().
  function moveRow(delta) {
    const ctx = tableContext();
    if (!ctx) return;
    moveTableRow({ pos: ctx.start, from: ctx.row, to: ctx.row + delta })(
      props.editor.state,
      props.editor.view.dispatch,
    );
  }

  function moveColumn(delta) {
    const ctx = tableContext();
    if (!ctx) return;
    moveTableColumn({
      pos: ctx.start,
      from: ctx.column,
      to: ctx.column + delta,
    })(props.editor.state, props.editor.view.dispatch);
  }

  function selectRowOrColumn(orientation) {
    const ctx = tableContext();
    if (!ctx) return;
    selectCellsByCoords(
      props.editor,
      ctx.pos,
      getIndexCoordinates({
        editor: props.editor,
        index: orientation === 'row' ? ctx.row : ctx.column,
        orientation,
        tablePos: ctx.pos,
      }),
    );
  }

  const tableActions = computed(() => [
    {
      name: 'addRowAbove',
      label: translations.value.menu.addRowAbove || 'Add row above',
      icon: 'riInsertRowTop',
      run: () => props.editor.chain().focus().addRowBefore().run(),
    },
    {
      name: 'addRowBelow',
      label: translations.value.menu.addRowBelow || 'Add row below',
      icon: 'riInsertRowBottom',
      run: () => props.editor.chain().focus().addRowAfter().run(),
    },
    {
      name: 'deleteRow',
      label: translations.value.menu.deleteRow || 'Delete row',
      icon: 'riDeleteRow',
      run: () => props.editor.chain().focus().deleteRow().run(),
    },
    {
      name: 'addColumnLeft',
      label: translations.value.menu.addColumnLeft || 'Add column left',
      icon: 'riInsertColumnLeft',
      run: () => props.editor.chain().focus().addColumnBefore().run(),
    },
    {
      name: 'addColumnRight',
      label: translations.value.menu.addColumnRight || 'Add column right',
      icon: 'riInsertColumnRight',
      run: () => props.editor.chain().focus().addColumnAfter().run(),
    },
    {
      name: 'deleteColumn',
      label: translations.value.menu.deleteColumn || 'Delete column',
      icon: 'riDeleteColumn',
      run: () => props.editor.chain().focus().deleteColumn().run(),
    },
    {
      name: 'mergeOrSplit',
      label: translations.value.menu.mergeOrSplit || 'Merge / Split cells',
      icon: 'riSplitCellsHorizontal',
      run: () => props.editor.chain().focus().mergeOrSplit().run(),
    },
    {
      name: 'toggleHeader',
      label: translations.value.menu.toggleHeader || 'Toggle header cell',
      icon: 'riBrush2Fill',
      run: () => props.editor.chain().focus().toggleHeaderCell().run(),
    },
    {
      name: 'moveRowUp',
      label: translations.value.menu.moveRowUp || 'Move row up',
      icon: 'riArrowUpLine',
      run: () => moveRow(-1),
    },
    {
      name: 'moveRowDown',
      label: translations.value.menu.moveRowDown || 'Move row down',
      icon: 'riArrowDownLine',
      run: () => moveRow(1),
    },
    {
      name: 'moveColumnLeft',
      label: translations.value.menu.moveColumnLeft || 'Move column left',
      icon: 'riArrowLeftLine',
      run: () => moveColumn(-1),
    },
    {
      name: 'moveColumnRight',
      label: translations.value.menu.moveColumnRight || 'Move column right',
      icon: 'riArrowRightLine',
      run: () => moveColumn(1),
    },
    {
      name: 'selectRow',
      label: translations.value.menu.selectRow || 'Select row',
      icon: 'riTableLine',
      run: () => selectRowOrColumn('row'),
    },
    {
      name: 'selectColumn',
      label: translations.value.menu.selectColumn || 'Select column',
      icon: 'riLayoutColumnLine',
      run: () => selectRowOrColumn('column'),
    },
    {
      name: 'deleteTable',
      label: translations.value.menu.deleteTable || 'Delete table',
      icon: 'riDeleteBin6Line',
      run: () => props.editor.chain().focus().deleteTable().run(),
    },
  ]);

  const shareActions = computed(() => [
    {
      name: 'bea',
      title: translations.value.share?.exportNoteDialogTitle || 'BEA',
      icon: 'riFileTextFill',
      busy: actionBusy.value.bea,
      disabled: exportRestricted.value,
      policyHint: exportRestrictedHint.value,
      handler: () => withExportFeedback('bea', isMobile
        ? () =>
            tryShareOrExport(shareBEA, () =>
              exportBEA(props.id, props.note?.title || '', props.editor)
            )
        : () => exportBEA(props.id, props.note?.title || '', props.editor)),
    },
    {
      name: 'html',
      title: 'HTML',
      icon: 'riPagesLine',
      busy: actionBusy.value.html,
      disabled: exportRestricted.value,
      policyHint: exportRestrictedHint.value,
      handler: () => withExportFeedback('html', isMobile
        ? () =>
            tryShareOrExport(shareHTML, () =>
              exportHTML(props.id, props.note?.title || '', props.editor)
            )
        : () => exportHTML(props.id, props.note?.title || '', props.editor)),
    },
    {
      name: 'markdown',
      title: 'Markdown',
      icon: 'riMarkdownLine',
      busy: actionBusy.value.markdown,
      disabled: exportRestricted.value,
      policyHint: exportRestrictedHint.value,
      handler: () => withExportFeedback('markdown', isMobile
        ? () =>
            tryShareOrExport(shareMD, () => exportMD(props.id, props.note?.title || '', props.editor))
        : () => exportMD(props.id, props.note?.title || '', props.editor)),
    },
    {
      name: 'pdf',
      title: 'PDF',
      icon: 'riFile2Line',
      busy: actionBusy.value.pdf,
      disabled: exportRestricted.value,
      policyHint: exportRestrictedHint.value,
      handler: () => withExportFeedback('pdf', handlePdfExport),
    },
  ]);

  const currentTextColor = computed(() =>
    props.editor.isActive('textStyle')
      ? props.editor.getAttributes('textStyle')?.color || null
      : null
  );

  const currentHighlightClass = computed(() =>
    props.editor.isActive('highlight')
      ? props.editor.getAttributes('highlight')?.color || null
      : null
  );

  const currentHighlightHex = computed(() => {
    const c = currentHighlightClass.value;
    if (!c) return null;
    const m = c.match(/#[0-9A-Fa-f]{6}/);
    return m ? m[0] : null;
  });

  function setHighlightColor(color) {
    const e = props.editor;
    if (!e) return;
    if (e.isActive('highlight', { color })) {
      e.chain().focus().unsetHighlight().run();
    } else {
      e.chain().focus().setHighlight({ color }).run();
    }
  }

  function setTextColor(color) {
    if (props.editor.isActive('textStyle', { color })) {
      props.editor
        .chain()
        .focus()
        .updateAttributes('textStyle', { color: null })
        .run();
    } else {
      props.editor.chain().focus().setColor(color).run();
    }
  }

  const fontSize = ref(16);
  const imgUrl = shallowRef('');
  const fileUrl = shallowRef('');
  const videoUrl = shallowRef('');
  const headingsTree = shallowRef([]);
  const showHeadingsTree = shallowRef(false);
  const container = ref();
  const store = reactive(uiState);

  function updateFontSize() {
    if (props.editor) {
      props.editor.chain().focus().setFontSize(`${fontSize.value}pt`).run();
    }
  }

  function getCurrentFontSize() {
    if (!props.editor) return null;
    const attrs = props.editor.getAttributes('textStyle');
    if (attrs.fontSize) return parseInt(attrs.fontSize, 10);
    const node = window.getSelection()?.anchorNode;
    if (!node) return null;
    const el = node.nodeType === 3 ? node.parentElement : node;
    const px = parseFloat(window.getComputedStyle(el).fontSize);
    return Math.round(px * (72 / 96));
  }

  function insertImage() {
    editorImage.set(normalizePath(imgUrl.value));
    imgUrl.value = '';
    props.editor.commands.focus();
  }

  function insertFile() {
    const url = normalizePath(fileUrl.value);
    const name = url.substring(url.lastIndexOf('/') + 1);
    // Pdf blocks are dev-only for now: prod files go to fileEmbed.
    if (import.meta.env.DEV && /\.pdf$/i.test(name)) {
      props.editor.commands.insertPdfBlock({ src: url, fileName: name });
    } else {
      props.editor.commands.setFileEmbed(url, name);
    }
    fileUrl.value = '';
  }

  function insertVideo() {
    props.editor.commands.setVideo(normalizePath(videoUrl.value));
    videoUrl.value = '';
  }

  function handleFileSelect(event) {
    const view = props.editor.view;
    for (const file of event.target.files) {
      const fileName = assetFileName(file);
      // Pdf blocks are dev-only for now: prod pdfs go to fileEmbed.
      const isPdf =
        import.meta.env.DEV &&
        (file.type || mime.getType(file.name) || '') === 'application/pdf';
      insertFileBlockOptimistic(view, {
        typeName: isPdf ? 'pdfBlock' : 'fileEmbed',
        insert: isPdf
          ? (tempSrc) => props.editor.commands.insertPdfBlock({ src: tempSrc, fileName })
          : (tempSrc) => props.editor.commands.setFileEmbed(tempSrc, fileName),
        file,
        preview: file,
        noteId: props.id,
        fileName,
      });
    }
  }

  function handleAudioSelect(event) {
    const view = props.editor.view;
    for (const file of event.target.files) {
      const fileName = assetFileName(file);
      insertFileBlockOptimistic(view, {
        typeName: 'Audio',
        insert: (tempSrc) => props.editor.commands.setAudio(tempSrc, fileName),
        file,
        preview: file,
        noteId: props.id,
        fileName,
      });
    }
  }

  function handleVideoSelect(event) {
    const view = props.editor.view;
    for (const file of event.target.files) {
      const fileName = assetFileName(file);
      insertFileBlockOptimistic(view, {
        typeName: 'Video',
        insert: (tempSrc) => props.editor.commands.setVideo(tempSrc, fileName),
        file,
        preview: file,
        noteId: props.id,
        fileName,
      });
    }
  }

  function getHeadingsTree() {
    const el = props.editor.options.element;
    headingsTree.value = Array.from(el.querySelectorAll('h1,h2,h3,h4')).map(
      (heading) => {
        let pos = null;
        try {
          pos = props.editor.view.posAtDOM(heading, 0);
        } catch {
          pos = null;
        }
        return {
          el: heading,
          tag: heading.tagName,
          top: heading.offsetTop,
          text: heading.innerText.slice(0, 120),
          pos,
        };
      }
    );
  }

  function setZoom(level) {
    void settings.set('zoomLevel', level).catch((err) => {
      console.warn('[settings] zoom write failed:', err?.message || err);
    });
  }

  function exitReader(){ store.inReaderMode=false; props.editor?.setOptions?.({editable:true}); document.documentElement.removeAttribute('data-reader-theme-legacy'); }
  function toggleReaderMode(){ setZoom(settings.values.zoomLevel); const next=!store.inReaderMode; store.inReaderMode=next; if(next){ props.editor?.setOptions?.({editable:false}); } else exitReader(); }

  function deleteNode() {
    dialog.confirm({
      title: translations.value.card.confirmPrompt,
      okText: translations.value.card.confirm,
      cancelText: translations.value.dialog.cancel,
      onConfirm: async () => {
        await noteStore.delete(props.id);
        router.push('/');
      },
    });
  }

  function changeWheelDirection(event) {
    if (container.value) {
      container.value.scrollLeft += event.deltaY + event.deltaX;
    }
  }

  const handleSelectionUpdate = () => {
    const size = getCurrentFontSize();
    if (size) {
      fontSize.value = parseInt(size, 10);
    }
  };

  let _unregShortcuts;
  onMounted(() => {
    _unregShortcuts = bindGlobalShortcuts({
      'mod+alt+h': () => (showHeadingsTree.value = !showHeadingsTree.value),
      'mod+shift+d': deleteNode,
      'mod+shift+f': toggleReaderMode,
    });
  });
  onUnmounted(() => _unregShortcuts?.());

  let _unregShortcuts2;
  onMounted(()=>{
    const onKey=(e)=>{ if(e.key==='Escape' && store.inReaderMode) exitReader(); };
    document.addEventListener('keydown', onKey);
    _unregShortcuts2=()=>{document.removeEventListener('keydown', onKey);};
    if (props.editor) props.editor.on('selectionUpdate', handleSelectionUpdate);
  });
  onUnmounted(()=>{ props.editor?.off?.('selectionUpdate', handleSelectionUpdate); _unregShortcuts2?.(); });

  const visibleItemIds = computed(
    () => new Set(visibleItems.value.map((item) => item.id))
  );
  const isItemVisible = (id) =>
    // Draw stays dev-only; visibility comes from the toolbar registry.
    (id !== 'draw' || import.meta.env.DEV) && visibleItemIds.value.has(id);
  const visibleInlineFormatItems = computed(() =>
    inlineFormatItems.filter((item) => isItemVisible(item.id))
  );
  const hasTextControls = computed(
    () =>
      isItemVisible('paragraph') ||
      isItemVisible('headings') ||
      isItemVisible('fontSize')
  );
  const hasFormattingControls = computed(
    () => visibleInlineFormatItems.value.length > 0 || isItemVisible('color')
  );
  const hasBlockControls = computed(
    () =>
      isItemVisible('lists') ||
      isItemVisible('blockquote') ||
      isItemVisible('codeBlock')
  );
  const hasMediaControls = computed(
    () =>
      isItemVisible('link') ||
      isItemVisible('image') ||
      isItemVisible('file') ||
      isItemVisible('video') ||
      isItemVisible('table') ||
      isItemVisible('draw')
  );
  const hasActionControls = computed(
    () =>
      isItemVisible('share') ||
      isItemVisible('readerMode') ||
      isItemVisible('delete')
  );

  return {
    store,
    translations,
    editorImage,
    visibleItems,
    showCustomizer,
    isRecording,
    formattedTime,
    toggleRecording,
    exportRestricted,
    exportRestrictedHint,
    currentTextColor,
    currentHighlightClass,
    currentHighlightHex,
    drawActions,
    fmtMap,
    highlighterColors,
    isTableActive,
    lists,
    setHighlightColor,
    setTextColor,
    shareActions,
    tableActions,
    textColors,
    isItemVisible,
    visibleInlineFormatItems,
    hasTextControls,
    hasFormattingControls,
    hasBlockControls,
    hasMediaControls,
    hasActionControls,
    changeWheelDirection,
    container,
    deleteNode,
    fileUrl,
    fontSize,
    getHeadingsTree,
    handleAudioSelect,
    handleFileSelect,
    handleVideoSelect,
    headingsTree,
    imgUrl,
    insertFile,
    insertImage,
    insertVideo,
    showHeadingsTree,
    toggleReaderMode,
    exitReader,
    updateFontSize,
    videoUrl,
  };
}
