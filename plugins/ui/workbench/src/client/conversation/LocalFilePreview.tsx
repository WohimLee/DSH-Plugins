import { useEffect, useId, useRef, useState } from 'react';
import type { DragEvent, ClipboardEvent } from 'react';
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots';
import { canPreviewImage, readAttachmentPreview } from './attachment-preview.js';

const fileLimit = 24;
type Entry = { id: number; file: File };
type Preview = { kind: 'text' | 'image'; value: string } | null;
type Locale = PropsLocale<'workbench'>;

function FilePreview({ entry, remove, t }: Locale & { entry: Entry; remove: () => void }) {
  const [preview, setPreview] = useState<Preview>();
  const { file } = entry;
  const name = file.name || t('filePreviewUnnamed');
  useEffect(() => {
    let live = true;
    if (canPreviewImage(file)) {
      const url = URL.createObjectURL(file);
      const image = new Image();
      image.src = url;
      void image.decode().then(() => {
        if (live) setPreview({ kind: 'image', value: url });
      }).catch(() => { if (live) setPreview(null); });
      return () => { live = false; URL.revokeObjectURL(url); };
    }
    void readAttachmentPreview(file).then(value => {
      if (live) setPreview(value === null ? null : { kind: 'text', value });
    });
    return () => { live = false; };
  }, [file]);
  return <li data-wb-file-preview-card={entry.id}>
    {preview?.kind === 'text' ? <pre data-wb-file-preview-text>{preview.value}</pre>
      : preview?.kind === 'image' ? <img alt="" data-wb-file-preview-image src={preview.value} />
        : <div data-wb-file-preview-fallback={preview === undefined ? 'loading' : 'ready'}><FileIcon /></div>}
    <span className="wb-file-preview-name" title={name}><FileIcon /> <span>{name}</span></span>
    <button type="button" data-wb-file-preview-remove aria-label={t('filePreviewRemove').replace('{name}', name)} onClick={remove}>×</button>
  </li>;
}

function FileIcon() {
  return <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 1.8h5l3.5 3.5v7.9a1 1 0 0 1-1 1h-7.5a1 1 0 0 1-1-1V2.8a1 1 0 0 1 1-1Z"/><path d="M9 2v3.5h3.5M5.5 8h4.9m-4.9 2.6h4.9"/></svg>;
}

/** A local-only preview, deliberately separate from the host's attachment and prompt lifecycle. */
export function LocalFilePreview({ t }: Locale) {
  const titleId = useId();
  const bodyId = useId();
  const panel = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<readonly Entry[]>([]);
  const [overLimit, setOverLimit] = useState(false);
  const nextId = useRef(0);
  useEffect(() => {
    const anchor = trigger.current;
    if (!open || !anchor || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      // A host takeover may hide its composer while keeping it mounted.
      if (anchor.getClientRects().length === 0) panel.current?.close();
    });
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [open]);
  const close = () => panel.current?.close();
  // The rc.5 document drop listener also accepts events over a modal. Stop them
  // only inside our dialog, leaving the native intake untouched when it is closed.
  const blockDrop = (event: DragEvent<HTMLDialogElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'dragover') event.dataTransfer.dropEffect = 'none';
  };
  const blockFilePaste = (event: ClipboardEvent<HTMLDialogElement>) => {
    if (!event.clipboardData.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return <>
    <button type="button" ref={trigger} data-wb-local-preview-trigger title={t('filePreviewOpen')} aria-label={`${t('filePreviewShort')} — ${t('filePreviewOpen')}`} aria-haspopup="dialog" onClick={event => {
      event.stopPropagation();
      panel.current?.showModal();
      setOpen(true);
      choose.current?.focus();
    }}><FileIcon /><span>{t('filePreviewShort')}</span></button>
    <dialog ref={panel} data-wb-local-preview role="dialog" aria-modal={open ? true : undefined} aria-labelledby={titleId} aria-describedby={bodyId}
      onDragEnterCapture={blockDrop} onDragOverCapture={blockDrop} onDragLeaveCapture={blockDrop}
      onDropCapture={blockDrop} onPasteCapture={blockFilePaste} onClick={event => event.stopPropagation()} onClose={() => {
      setOpen(false);
      setEntries([]);
      setOverLimit(false);
      const anchor = trigger.current;
      if (anchor?.getClientRects().length) anchor.focus({ preventScroll: true });
    }}>
      <div className="wb-file-preview-head">
        <h2 id={titleId}>{t('filePreviewTitle')}</h2>
        <button type="button" aria-label={t('close')} onClick={close}>×</button>
      </div>
      <p id={bodyId}>{t('filePreviewNotice')}</p>
      {open && <input hidden ref={picker} type="file" multiple onChange={event => {
        if (!panel.current?.open || picker.current !== event.currentTarget) return;
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        const remaining = Math.max(0, fileLimit - entries.length);
        setOverLimit(files.length > remaining);
        setEntries([...entries, ...files.slice(0, remaining).map(file => ({ id: ++nextId.current, file }))]);
      }} />}
      <button type="button" className="wb-file-preview-choose" ref={choose} onClick={() => picker.current?.click()}>{t('filePreviewChoose')}</button>
      {overLimit && <p role="status">{t('filePreviewLimit').replace('{count}', String(fileLimit))}</p>}
      {open && entries.length > 0 && <ul className="wb-file-preview-list">
        {entries.map(({ id, file }, index) => <FilePreview key={id} entry={{ id, file }} t={t} remove={() => {
          const adjacent = entries[index + 1] ?? entries[index - 1];
          const nextFocus = adjacent && panel.current?.querySelector<HTMLButtonElement>(`[data-wb-file-preview-card="${adjacent.id}"] button`);
          (nextFocus || choose.current)?.focus();
          setEntries(items => items.filter(item => item.id !== id));
          setOverLimit(false);
        }} />)}
      </ul>}
    </dialog>
  </>;
}
