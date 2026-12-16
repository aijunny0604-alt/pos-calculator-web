import { useEffect, useId, useRef, useState } from 'react';
import { Camera, Check, ChevronDown, ImagePlus, ScanLine, X } from 'lucide-react';
import { formatLogenTracking, normalizeLogenTracking } from '@/lib/logenTracking';
import { createLogenPhotoScanner } from '@/lib/logenPhotoScan';
import ViewportModal from '@/components/ui/ViewportModal';

const control = 'inline-flex items-center justify-center gap-1.5 min-h-11 rounded-lg border border-[var(--border)] bg-[var(--card)] px-3 py-2 text-sm font-semibold hover:bg-[var(--accent)] disabled:opacity-50';
const input = 'min-h-11 min-w-0 w-full rounded-lg border border-[var(--border)] bg-[var(--card)] px-2 py-2 text-sm';

function isClipboardImage(file) {
  return file.type.startsWith('image/') || (!file.type && /\.(avif|bmp|gif|hei[cf]|jpe?g|png|tiff?|webp)$/i.test(file.name));
}

function hasDraggedFiles(event) {
  return Array.from(event.dataTransfer?.types || []).includes('Files');
}

function ScanSession({ bulk, orders, onAttach, onPendingChange, disabled, scopeRef }) {
  const [photos, setPhotos] = useState([]);
  const [camera, setCamera] = useState('off');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const [fileError, setFileError] = useState('');
  const [assignError, setAssignError] = useState('');
  const [preview, setPreview] = useState(null);
  const [dragging, setDragging] = useState(false);
  const dropRef = useRef(null);
  const dragDepth = useRef(0);
  const fileRef = useRef(null);
  const mobileCaptureRef = useRef(null);
  const videoRef = useRef(null);
  const cameraButton = useRef(null);
  const closeButton = useRef(null);
  const captureButton = useRef(null);
  const urls = useRef(new Set());
  const scan = useRef(null);
  const sequence = useRef(0);
  const active = useRef(false);
  const generation = useRef(0);
  const queue = useRef([]);
  const running = useRef(false);
  const capturing = useRef(false);
  const attach = useRef(onAttach);
  attach.current = onAttach;

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      generation.current += 1;
      scan.current?.close();
      scan.current = null;
      queue.current = [];
      urls.current.forEach((url) => URL.revokeObjectURL(url));
      urls.current.clear();
    };
  }, []);

  useEffect(() => {
    if (camera !== 'on') return;
    const trigger = cameraButton.current;
    closeButton.current?.focus({ preventScroll: true });
    let stopped = false;
    let stream;
    const start = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1440 } },
        });
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return; }
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        if (!stopped) setCameraReady(true);
      } catch {
        if (!stopped) {
          setCameraError('카메라를 열 수 없습니다. 기기 카메라로 찍거나 사진을 첨부해 주세요.');
          setCamera('off');
        }
      }
    };
    start();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((track) => track.stop());
      trigger?.focus({ preventScroll: true });
    };
  }, [camera]);

  const pending = photos.some((photo) => photo.status === 'waiting' || (!bulk && !photo.applied));
  useEffect(() => { onPendingChange?.(pending); }, [onPendingChange, pending]);
  useEffect(() => () => onPendingChange?.(false), [onPendingChange]);

  const updatePhoto = (id, patch) => setPhotos((current) =>
    current.map((photo) => photo.id === id ? { ...photo, ...patch } : photo));

  function removePhoto(photo) {
    queue.current = queue.current.filter((queued) => queued.id !== photo.id);
    urls.current.delete(photo.url);
    URL.revokeObjectURL(photo.url);
    setPhotos((current) => current.filter((item) => item.id !== photo.id));
    setPreview((current) => current === photo.id ? null : current);
    setAssignError('');
  }

  async function processPhotos() {
    if (running.current) return;
    running.current = true;
    const run = generation.current;
    const scanner = scan.current ||= createLogenPhotoScanner();
    try {
      while (queue.current.length && generation.current === run) {
        const photo = queue.current.shift();
        try {
          const result = await scanner.read(photo.url);
          if (!active.current || run !== generation.current || !urls.current.has(photo.url)) continue;
          const number = result.candidates.length === 1 ? result.candidates[0] : '';
          const applied = !bulk && number ? !!attach.current(number) : false;
          updatePhoto(photo.id, { ...result, number, status: 'done', applied });
        } catch {
          if (active.current && run === generation.current) {
            updatePhoto(photo.id, { status: 'error' });
          }
        }
      }
    } finally {
      if (generation.current === run) running.current = false;
    }
  }

  function addPhotos(files) {
    const entries = Array.from(files).filter((file) => file.type.startsWith('image/') || !file.type);
    setFileError(entries.length < files.length ? '이미지 파일만 인식할 수 있습니다.' : '');
    if (!entries.length) return;
    if (!bulk) {
      if (running.current) {
        generation.current += 1;
        scan.current?.close();
        scan.current = null;
        running.current = false;
      }
      for (const url of urls.current) URL.revokeObjectURL(url);
      urls.current.clear();
      queue.current = [];
      setPreview(null);
    }
    const next = (bulk ? entries : entries.slice(0, 1)).map((file) => {
      const url = URL.createObjectURL(file);
      urls.current.add(url);
      return { id: ++sequence.current, url, status: 'waiting', candidates: [], number: '', orderId: '', applied: false };
    });
    onPendingChange?.(true);
    setAssignError('');
    setPhotos((current) => bulk ? [...current, ...next] : next);
    queue.current.push(...next);
    void processPhotos();
  }

  useEffect(() => {
    if (!disabled) dropRef.current?.focus({ preventScroll: true });
  }, []); // Keep keyboard paste in the active scanner when its panel opens.

  useEffect(() => {
    if (disabled) return;
    const section = scopeRef.current;
    const scope = section?.closest('[role="dialog"], .modal-card-safe') || section;
    const paste = (event) => {
      if (event.defaultPrevented) return;
      const { clipboardData } = event;
      let files = Array.from(clipboardData?.files || []).filter(isClipboardImage);
      if (!files.length) {
        files = Array.from(clipboardData?.items || [])
          .filter((item) => item.kind === 'file')
          .map((item) => item.getAsFile())
          .filter((file) => file && isClipboardImage(file));
      }
      if (!files.length) return;
      event.preventDefault();
      addPhotos(files);
    };
    scope?.addEventListener('paste', paste);
    return () => scope?.removeEventListener('paste', paste);
  }, [addPhotos, disabled, scopeRef]);

  function onDragEnter(event) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    dragDepth.current += 1;
    if (!disabled) setDragging(true);
  }

  function onDragOver(event) {
    if (!hasDraggedFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
  }

  function onDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (!dragDepth.current) setDragging(false);
  }

  function onDrop(event) {
    if (!hasDraggedFiles(event) && !event.dataTransfer?.files.length) return;
    event.preventDefault();
    event.stopPropagation();
    dragDepth.current = 0;
    setDragging(false);
    if (!disabled && event.dataTransfer.files.length) addPhotos(event.dataTransfer.files);
  }

  function startCamera() {
    setCameraError('');
    if (camera !== 'off') {
      setCamera('off');
    } else if (navigator.mediaDevices?.getUserMedia) {
      setCameraReady(false);
      setCamera('on');
    } else {
      mobileCaptureRef.current?.click();
    }
  }

  function takePhoto() {
    const video = videoRef.current;
    if (!video?.videoWidth || capturing.current) return;
    capturing.current = true;
    const frame = document.createElement('canvas');
    frame.width = video.videoWidth;
    frame.height = video.videoHeight;
    frame.getContext('2d').drawImage(video, 0, 0);
    frame.toBlob((blob) => {
      capturing.current = false;
      if (active.current && blob) addPhotos([blob]);
    }, 'image/jpeg', 0.93);
    if (!bulk) setCamera('off');
  }

  function apply(photo) {
    const number = normalizeLogenTracking(photo.number);
    if (!number) return;
    if (!onAttach(number, photo.orderId)) {
      setAssignError('이미 연결된 송장번호이거나 선택한 주문에 송장이 입력되어 있습니다.');
      return;
    }
    const linkedTo = orders?.find((order) => order.id === photo.orderId)?.label;
    updatePhoto(photo.id, { applied: true, number, linkedTo });
    setAssignError('');
  }

  const openFiles = (event) => {
    addPhotos(event.currentTarget.files);
    event.currentTarget.value = '';
  };
  const readyCount = photos.filter((photo) => photo.status !== 'waiting').length;
  const duplicate = (photo) => bulk && photo.number && orders.some((order) =>
    normalizeLogenTracking(order.tracking) === normalizeLogenTracking(photo.number));

  return (
    <div className="space-y-3 rounded-b-xl border border-t-0 border-[var(--border)] bg-[var(--background)] p-3"
      onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <div className="flex flex-wrap gap-2">
        <input ref={fileRef} hidden type="file" accept="image/*" multiple={bulk} onChange={openFiles} aria-label="송장 사진 파일" />
        <input ref={mobileCaptureRef} hidden type="file" accept="image/*" capture="environment" onChange={openFiles} aria-label="기기 카메라 사진" />
        <button type="button" className={control} onClick={() => fileRef.current.click()} disabled={disabled}>
          <ImagePlus size={16} aria-hidden="true" /> {bulk ? '사진 여러 장 첨부' : '사진 첨부'}
        </button>
        <button ref={cameraButton} type="button" className={control} onClick={startCamera} disabled={disabled} aria-haspopup="dialog">
          <Camera size={16} aria-hidden="true" /> 카메라 열기
        </button>
      </div>
      <button ref={dropRef} type="button" onClick={() => fileRef.current.click()} disabled={disabled}
        className={`flex w-full items-center justify-center gap-2 rounded-lg border border-dashed px-3 py-3 text-center text-sm font-semibold transition-colors disabled:opacity-50 ${dragging && !disabled ? 'border-[var(--primary)] bg-[var(--accent)] text-[var(--primary)]' : 'border-[var(--border)] bg-[var(--card)] text-[var(--muted-foreground)] hover:bg-[var(--accent)]'}`}>
        <ImagePlus size={17} className="shrink-0" aria-hidden="true" />
        <span>{dragging && !disabled ? '사진을 놓으면 인식합니다' : '사진 파일을 놓거나 Ctrl+V로 붙여넣기'}</span>
      </button>
      {!photos.length && <p className="text-xs text-[var(--muted-foreground)]">사진은 이 기기에서만 처리됩니다.</p>}
      {cameraError && (
        <div className="space-y-2" role="status">
          <p className="text-xs text-[var(--muted-foreground)]">{cameraError}</p>
          <button type="button" className={control} disabled={disabled} onClick={() => mobileCaptureRef.current.click()}>기기 카메라로 찍기</button>
        </div>
      )}
      {camera === 'on' && (
        <ViewportModal animated className="store-dispatch-backdrop move-dialog-backdrop" style={{ zIndex: 1500 }}
          onClick={(event) => { event.stopPropagation(); setCamera('off'); }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Escape') setCamera('off');
            if (event.key === 'Tab') {
              event.preventDefault();
              const capture = captureButton.current;
              (event.target === closeButton.current && !capture?.disabled ? capture : closeButton.current)?.focus();
            }
          }}>
          <div role="dialog" aria-modal="true" aria-label="로젠 송장 촬영"
            className="move-dialog store-dispatch-dialog flex h-full max-h-[850px] w-full max-w-2xl flex-col overflow-hidden border bg-[var(--card)]"
            onClick={(event) => event.stopPropagation()}>
            <header className="flex shrink-0 items-center gap-2 px-4 py-2">
              <ScanLine size={20} className="text-[var(--primary)]" aria-hidden="true" />
              <h2 className="flex-1 font-bold">로젠 송장 촬영</h2>
              <button ref={closeButton} type="button" className={control} aria-label="카메라 닫기" onClick={() => setCamera('off')}>
                <X size={18} aria-hidden="true" />
              </button>
            </header>
            <video ref={videoRef} autoPlay muted playsInline aria-label="송장 촬영 미리보기"
              className="min-h-0 w-full flex-1 bg-black object-contain" />
            <footer className="shrink-0 space-y-2 p-3">
              <p className="text-center text-xs text-[var(--muted-foreground)]" role="status">
                {bulk && photos.length ? `사진 ${photos.length}장 · 계속 찍거나 닫고 주문에 연결하세요.` : '송장번호와 바코드가 선명하게 보이도록 맞춰 주세요.'}
              </p>
              <button ref={captureButton} type="button" className="flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-[var(--primary)] font-bold text-white disabled:opacity-50"
                onClick={takePhoto} disabled={disabled || !cameraReady}>
                <Camera size={20} aria-hidden="true" /> {cameraReady ? '촬영' : '카메라 연결 중…'}
              </button>
            </footer>
          </div>
        </ViewportModal>
      )}
      {fileError && <p role="status" className="text-xs text-[var(--destructive)]">{fileError}</p>}
      {bulk && photos.length > 0 && <p role="status" className="text-xs font-semibold text-[var(--muted-foreground)]">사진 확인 {readyCount}/{photos.length}장 · 주문 연결 {photos.filter((photo) => photo.applied).length}건</p>}
      {!!photos.length && <ul className="space-y-2">
        {photos.map((photo) => {
          const repeated = !photo.applied && duplicate(photo);
          const valid = !!normalizeLogenTracking(photo.number);
          return (
            <li key={photo.id} className="min-w-0 space-y-2 rounded-lg border border-[var(--border)] bg-[var(--card)] p-2">
              <div className="flex items-start gap-2">
                <button type="button" className="shrink-0 rounded-md" onClick={() => setPreview(preview === photo.id ? null : photo.id)}
                  aria-label={`사진 ${photo.id} 원본 확인`} aria-expanded={preview === photo.id}>
                  {photo.thumbnail ? <img src={photo.thumbnail} alt="" className="h-11 w-12 rounded-md bg-[var(--background)] object-cover" />
                    : <span className="grid h-11 w-12 place-items-center rounded-md bg-[var(--background)] text-[var(--muted-foreground)]"><ImagePlus size={17} aria-hidden="true" /></span>}
                </button>
                <div className="min-w-0 flex-1 self-center" aria-live="polite">
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {photo.status === 'waiting' ? '송장 인식 중…' : photo.status === 'error' ? '인식 실패 · 사진을 확인해 주세요'
                      : photo.candidates.length > 1 ? '여러 번호가 발견되었습니다' : photo.candidates.length === 0 ? '송장번호를 찾지 못했습니다'
                      : photo.source === 'barcode' ? '바코드 인식' : '인쇄 숫자 OCR · 원본 확인'}
                  </p>
                  {photo.number && <p className="font-mono text-sm font-bold tabular-nums">{formatLogenTracking(photo.number)}</p>}
                  {photo.applied && <p className="flex min-w-0 items-center gap-1 text-xs font-semibold text-[var(--primary)]">
                    <Check size={14} className="shrink-0" aria-hidden="true" /><span className="break-words">{photo.linkedTo || '송장번호 입력 완료'}</span>
                  </p>}
                </div>
                <button type="button" className={`${control} !px-2 min-w-11`} onClick={() => removePhoto(photo)} disabled={disabled}
                  aria-label={`사진 ${photo.id} 제거`}><X size={16} aria-hidden="true" /></button>
              </div>
              {preview === photo.id && <img src={photo.url} alt={`송장 사진 ${photo.id} 원본`} className="max-h-72 w-full rounded-md object-contain" />}
              {photo.status !== 'waiting' && !photo.applied && (
                <div className="space-y-2">
                  {photo.candidates.length > 1 && (
                    <select className={input} aria-label={`사진 ${photo.id} 송장번호 후보`} value={photo.candidates.includes(photo.number) ? photo.number : ''}
                      onChange={(event) => updatePhoto(photo.id, { number: event.target.value })} disabled={disabled}>
                      <option value="">송장번호 후보 선택</option>
                      {photo.candidates.map((number) => <option key={number} value={number}>{formatLogenTracking(number)}</option>)}
                    </select>
                  )}
                  <input className={`${input} font-mono`} aria-label={`사진 ${photo.id} 송장번호`} inputMode="numeric" type="text" placeholder="로젠 송장번호 11자리"
                    value={photo.number} onChange={(event) => updatePhoto(photo.id, { number: event.target.value })} disabled={disabled} />
                  {bulk && (
                    <select className={input} aria-label={`사진 ${photo.id} 연결할 주문`} value={photo.orderId}
                      onChange={(event) => updatePhoto(photo.id, { orderId: event.target.value })} disabled={disabled}>
                      <option value="">연결할 주문 선택</option>
                      {orders.map((order) => <option key={order.id} value={order.id} disabled={!!order.tracking?.trim()}>{order.label}{order.tracking?.trim() ? ' · 입력됨' : ''}</option>)}
                    </select>
                  )}
                  {repeated && <p className="text-xs text-[var(--destructive)]">같은 송장번호가 이미 입력되어 있습니다.</p>}
                  <button type="button" className={`${control} w-full text-[var(--primary)]`} onClick={() => apply(photo)}
                    disabled={disabled || !valid || repeated || (bulk && !photo.orderId)}>
                    {bulk ? '선택한 주문에 입력' : '송장번호 입력'}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>}
      {assignError && <p role="status" className="text-xs text-[var(--destructive)]">{assignError}</p>}
    </div>
  );
}

export default function LogenScanControl({ onAttach, orders, onPendingChange, initiallyOpen = false, disabled = false }) {
  const [open, setOpen] = useState(initiallyOpen);
  const regionId = useId();
  const scopeRef = useRef(null);
  const bulk = !!orders;
  return (
    <section ref={scopeRef} className="min-w-0">
      <button type="button" className={`${control} w-full justify-start text-[var(--primary)] ${open ? 'rounded-b-none' : ''}`}
        onClick={() => { if (open) onPendingChange?.(false); setOpen(!open); }}
        aria-expanded={open} aria-controls={open ? regionId : undefined} disabled={disabled}>
        <ScanLine size={17} aria-hidden="true" /> {bulk ? '로젠 송장 일괄 인식' : '로젠 송장 사진 인식'}
        <ChevronDown size={15} className={`ml-auto ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
      </button>
      {open && <div id={regionId}><ScanSession bulk={bulk} orders={orders} onAttach={onAttach} onPendingChange={onPendingChange} disabled={disabled} scopeRef={scopeRef} /></div>}
    </section>
  );
}
