from pathlib import Path
p=Path('src/modules/knowledge/OnlyOfficeDocument.tsx');s=p.read_text(encoding='utf-8')
s=s.replace("import {invoke} from '@/api';", "import {invoke} from '@/api';\nimport { DocumentOpenWait } from './DocumentOpenWait';")
s=s.replace('type Props={libraryId:', 'type Props={openedAt?:number;libraryId:')
a=s.index('/** 从打开动作发起计');b=s.index('export const OnlyOfficeDocument',a);s=s[:a]+s[b:]
s=s.replace('function OnlyOfficeDocument({libraryId,','function OnlyOfficeDocument({openedAt,libraryId,')
s=s.replace("  const [state,setState]", "  const [startedAt,setStartedAt]=useState(()=>openedAt??performance.now());\n  const firstOpen=useRef(true);\n  const [state,setState]")
s=s.replace('if (!visible || serviceReady) return;', 'if (!visible || serviceReady || cancelled) return;')
s=s.replace('},[visible,serviceReady]);','},[visible,serviceReady,cancelled]);')
s=s.replace("    requestedMode.current=editing;", "    if(firstOpen.current)firstOpen.current=false;else setStartedAt(performance.now());\n    requestedMode.current=editing;")
s=s.replace("    setBusy(true);\n    setError('');\n    const task=", "    setStartedAt(performance.now());\n    setBusy(true);\n    setError('');\n    const task=")
s=s.replace("    try{setState(await invoke<OfficeState>('kb_onlyoffice_control',{action:'start'}));}", "    setStartedAt(performance.now());\n    const serial=++generation.current;\n    try{const next=await invoke<OfficeState>('kb_onlyoffice_control',{action:'start'});if(serial===generation.current)setState(next);}")
s=s.replace("    catch(error){setError(String(error));}\n    finally{setBusy(false);}", "    catch(error){if(serial===generation.current)setError(String(error));}\n    finally{if(serial===generation.current)setBusy(false);}")
a=s.index('  const waitPhase:');b=s.index('  const errorText=',a)
s=s[:a]+'''  const waitPhase: WaitPhase = (busy && session && !loading) ? 'saving'
    : cancelled ? 'cancelled'
    : (error || openFailed || serviceFailed) ? 'failed'
    : loading ? 'reading'
    : preparing || (busy && serviceReady) ? 'preparing'
    : serviceStarting || busy ? 'starting'
    : state === null ? 'checking' : 'idle';
  const waiting = ['checking','starting','preparing','reading','saving'].includes(waitPhase);
''' + s[b:]
a=s.index('      {waiting&&<div');b=s.index('      {session&&!openFailed',a)
s=s[:a]+'''      <span className="kw-open-announcement" role="status" aria-live="polite" aria-atomic="true">{waiting ? WAIT_COPY[waitPhase] : cancelled ? '已取消打开' : openFailed ? '无法打开文档' : session?.ready ? '文档已打开' : ''}</span>
      {waiting&&<DocumentOpenWait title={WAIT_COPY[waitPhase]} detail={WAIT_DETAIL[waitPhase]} startedAt={startedAt} saving={waitPhase==='saving'} onCancel={cancel}/>}
''' +s[b:]
s=s.replace('{!waiting&&!session&&(errorText||cancelled)', '{!waiting&&(!session||openFailed)&&(errorText||cancelled||openFailed)')
s=s.replace("{!busy&&state?.installed&&<>", "{!busy&&<>")
s=s.replace("{serviceReady||cancelled?'重新打开文档':serviceFailed?'重新启动服务':'启动文档服务'}", "重新打开文档")
s=s.replace('<div className="kw-onlyoffice-status" role="status">','<div className="kw-onlyoffice-status">')
p.write_text(s,encoding='utf-8')

p=Path('src/modules/knowledge/PagedDocumentPreview.tsx');s=p.read_text(encoding='utf-8')
s=s.replace("import './document-preview.css';", "import './document-preview.css';\nimport { DocumentOpenWait } from './DocumentOpenWait';")
s=s.replace('export function PagedDocumentPreview({ libraryId,', 'export function PagedDocumentPreview({ openedAt, libraryId,')
s=s.replace('  libraryId: string; info:', '  openedAt?: number; libraryId: string; info:')
s=s.replace("useState<'loading' | 'ready' | 'failed'>", "useState<'loading' | 'painting' | 'ready' | 'failed'>")
s=s.replace('  const [elapsed, setElapsed] = useState(0);', '  const [startedAt, setStartedAt] = useState(() => openedAt ?? performance.now());\n  const abortRef = useRef<() => void>(() => undefined);')
a=s.index('  // CR-142 第 4 条：PDF');b=s.index('  const cancel =',a);s=s[:a]+s[b:]
s=s.replace("    const request = requestRef.current;", "    abortRef.current();\n    const request = requestRef.current;")
s=s.replace("    setPhase('loading');", "    abortRef.current = () => { alive = false; range?.abort(); void loading?.destroy().catch(() => undefined); };\n    setPhase('loading');")
s=s.replace("documentRef.current = pdf; setPages(pdf.numPages); setPhase('ready');", "documentRef.current = pdf; setPages(pdf.numPages); setPhase('painting');")
s=s.replace("  const rememberSize =", "  const firstPaint = useCallback((ok: boolean) => { if (!requestRef.current) return; if (ok) setPhase('ready'); else { setPhase('failed'); setError('CORRUPT: PDF 首屏无法绘制'); abortRef.current(); } }, []);\n  const rememberSize =")
s=s.replace("  return <div className=\"kp-paged-document\"", "  const waiting = phase === 'loading' || phase === 'painting';\n  return <div className=\"kp-paged-document\"")
s=s.replace("    {phase === 'ready' && <div", "    <span className=\"kw-open-announcement\" role=\"status\" aria-live=\"polite\">{waiting ? '正在读取文档…' : phase === 'ready' ? '文档已打开' : failure.title}</span>\n    {waiting && <DocumentOpenWait title=\"正在读取文档…\" detail={phase === 'painting' ? '正在绘制 PDF 首屏。' : '正在核对文件版本并读取页面…'} startedAt={startedAt} onCancel={cancel}/>}\n    {phase === 'ready' && <div",1)
s=s.replace("aria-busy={phase === 'loading'}", "aria-busy={waiting}")
s=s.replace("{phase === 'ready' && documentRef.current ?", "{(phase === 'ready' || phase === 'painting') && documentRef.current ?")
s=s.replace('onSize={rememberSize} />', 'onSize={rememberSize} onPaint={number === 1 && phase === \'painting\' ? firstPaint : undefined} />')
a=s.index(' : <section className="kp-preview-state"');b=s.index('</section>}',a)+len('</section>}')
s=s[:a]+''' : phase === 'failed' ? <section className="kp-preview-state" role="alert"><h2>{failure.title}</h2><p>{failure.message}</p>{failure.retry && <button className="btn" onClick={() => { setStartedAt(performance.now()); setGeneration(value => value + 1); }}>重新打开文档</button>}{failure.download && <button className="btn" disabled={exporting} onClick={onExport}>下载原件</button>}{!failure.download && <button className="btn" onClick={onRefreshDirectory}>刷新目录</button>}</section> : null}''' +s[b:]
s=s.replace('function ContinuousPage({ pdf, page, scalePage, onSize }:', 'function ContinuousPage({ pdf, page, scalePage, onSize, onPaint }:')
s=s.replace('onSize: (page: number, size: PageSize) => void })', 'onSize: (page: number, size: PageSize) => void; onPaint?: (ok: boolean) => void })')
s=s.replace("  const [retry, setRetry] = useState(0);", "  const [retry, setRetry] = useState(0);\n  const paintCallback = useRef(onPaint); paintCallback.current = onPaint;")
s=s.replace("await textLayer.render(); if (alive) setState('ready');", "await textLayer.render(); if (alive) { setState('ready'); paintCallback.current?.(true); }")
s=s.replace("if (alive) setState('error');", "if (alive) { setState('error'); paintCallback.current?.(false); }")
s=s.replace("{state === 'loading' && <div", "{state === 'loading' && !onPaint && <div")
p.write_text(s,encoding='utf-8')

p=Path('src/modules/knowledge/Reader.tsx');s=p.read_text(encoding='utf-8')
s=s.replace("import { OnlyOfficeDocument,", "import { DocumentOpenWait } from './DocumentOpenWait';\nimport { OnlyOfficeDocument,")
s=s.replace('  const [noteLoading, setNoteLoading]', '  const openingAction = useRef({ noteId: initialNoteId ?? \'\', startedAt: performance.now() });\n  const [noteLoading, setNoteLoading]')
s=s.replace('  const loadFile = useCallback(async (node: NoteNode) => {', "  const loadFile = useCallback(async (node: NoteNode) => {\n    if (openingAction.current.noteId !== node.noteId) openingAction.current = { noteId: node.noteId, startedAt: performance.now() };")
s=s.replace('  const select = (key: string, officeSaved=false, onSelected?: () => void) => {', "  const select = (key: string, officeSaved=false, onSelected?: () => void) => {\n    if (!officeSaved && key !== session.current) openingAction.current = { noteId: key, startedAt: performance.now() };")
s=s.replace('<div className="kw-empty">读取原件中…</div>', '<div className="kw-metadata-wait"><span className="kw-open-announcement" role="status">正在准备文档…</span><DocumentOpenWait title="正在准备文档…" detail="正在读取文件信息。" startedAt={openingAction.current.startedAt} onCancel={() => { requestSeq.current += 1; setNoteLoading(false); setNoteError("已取消打开"); }}/></div>')
s=s.replace('<PagedDocumentPreview ', '<PagedDocumentPreview openedAt={openingAction.current.startedAt} ')
s=s.replace('<OnlyOfficeDocument ref=', '<OnlyOfficeDocument openedAt={openingAction.current.startedAt} ref=')
p.write_text(s,encoding='utf-8')
