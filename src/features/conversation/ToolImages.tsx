import { memo, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { convertFileSrc } from '@tauri-apps/api/core';
import { X } from 'lucide-react';
import type { ToolImage } from '../../../contract/common';
import { Modal } from '../../ui/Modal';
import { imageCaption, imageFileName, imagesLabel, stepImage, visibleThumbs } from './tool-images';
import './conversation.css';

// tool-images: the images a tool handed back to the model, kept inside its
// row's meta cell — up to three 24×16 thumbnails and a count, so the row stays
// 34px tall (Figma "25 · Transcript / Tool images — compact"). A click opens
// the full-size viewer. The file is the core's (decoded off the
// tool_result into `app_data/tool-images/`, a dir the core grants the asset
// protocol at startup), so `convertFileSrc` resolves it here and after a reopen.

function assetSrc(path: string): string {
  try {
    return convertFileSrc(path);
  } catch {
    return '';
  }
}

function Thumb({ image, index }: { image: ToolImage; index: number }) {
  const [failed, setFailed] = useState(false);
  const src = failed ? '' : assetSrc(image.path);
  return src ? (
    <img className="tool-images__thumb" data-index={index} src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
  ) : (
    <span className="tool-images__thumb tool-images__thumb--failed" data-index={index} aria-hidden="true">
      ▣
    </span>
  );
}

function Viewer({ images, index, onIndex, onClose }: { images: ToolImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const image = images[index]!;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const next = stepImage(index, images.length, e.key);
      if (next === null) return;
      e.preventDefault();
      e.stopPropagation();
      onIndex(next);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [index, images.length, onIndex]);
  // Portaled: a transcript ancestor with a transform or overflow would otherwise
  // trap the fixed backdrop inside the tool rail.
  return createPortal(
    <Modal onClose={onClose} width={960} align="center" closeOnBackdropClick closeOnEscape className="tool-images__backdrop">
      <div className="tool-images__viewer">
        <div className="tool-images__viewer-head">
          <span className="tool-images__viewer-name">{imageFileName(image)}</span>
          <span className="tool-images__viewer-meta">
            {imageCaption(image)}
            {images.length > 1 && ` · ${index + 1}/${images.length}`}
          </span>
          <button type="button" className="tool-images__close" aria-label="Close image" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="tool-images__stage">
          <img className="tool-images__full" src={assetSrc(image.path)} alt={imageFileName(image)} />
        </div>
      </div>
    </Modal>,
    document.body,
  );
}

function ToolImagesImpl({ images }: { images: ToolImage[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const close = useCallback(() => setOpen(null), []);
  const { shown, overflow } = visibleThumbs(images);
  const label = imagesLabel(images.length);
  return (
    <>
      <button
        type="button"
        className="tool-images"
        title={images.map((image) => `${imageFileName(image)} · ${imageCaption(image)}`).join('\n')}
        aria-label={`Open ${label}`}
        // The row is itself a disclosure: a click here must never also toggle
        // the step detail (its keyboard toggle ignores keys from children).
        // A click on a thumbnail opens that image; anywhere else, the first.
        onClick={(e) => {
          e.stopPropagation();
          const hit = (e.target as HTMLElement).closest<HTMLElement>('[data-index]');
          setOpen(hit ? Number(hit.dataset.index) : 0);
        }}
      >
        <span className="tool-images__thumbs">
          {shown.map((image, i) => (
            <Thumb key={image.path} image={image} index={i} />
          ))}
          {overflow > 0 && <span className="tool-images__overflow">+{overflow}</span>}
        </span>
        <span className="tool-images__label">{label}</span>
      </button>
      {open !== null && open < images.length && (
        // The viewer is portaled to <body>, but React still bubbles its clicks
        // up this tree — through the row's own toggle. Stop them here.
        <span className="tool-images__portal" onClick={(e) => e.stopPropagation()}>
          <Viewer images={images} index={open} onIndex={setOpen} onClose={close} />
        </span>
      )}
    </>
  );
}
export const ToolImages = memo(ToolImagesImpl);
