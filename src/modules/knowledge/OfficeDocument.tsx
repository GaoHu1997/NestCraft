import { forwardRef, type ForwardedRef } from 'react';
import type { KnowledgeFileInfo } from '@/api';
import { NativeOfficeDocument } from './native/NativeOfficeDocument';
import { OnlyOfficeDocument, type OnlyOfficeHandle } from './OnlyOfficeDocument';

export interface OfficeDocumentHandle {
  close(): Promise<boolean>;
}

type Props = {
  openedAt?: number;
  libraryId: string;
  info: KnowledgeFileInfo;
  editing: boolean;
  visible: boolean;
  onCommitted: () => void;
  onExport: () => void;
  onPlugins?: () => void;
};

/**
 * CR-150: DOCX/XLSX/PPTX use the built-in engine; legacy binary formats keep the
 * existing controlled local service path until a dedicated legacy converter is shipped.
 */
export const OfficeDocument = forwardRef<OfficeDocumentHandle, Props>(function OfficeDocument(props, ref) {
  if (/\.(docx|xlsx|pptx)$/i.test(props.info.relativeUri)) {
    return <NativeOfficeDocument
      openedAt={props.openedAt}
      ref={ref as ForwardedRef<OfficeDocumentHandle>}
      libraryId={props.libraryId}
      info={props.info}
      editing={props.editing}
      visible={props.visible}
      onCommitted={props.onCommitted}
      onExport={props.onExport}
    />;
  }
  return <OnlyOfficeDocument
    openedAt={props.openedAt}
    ref={ref as ForwardedRef<OnlyOfficeHandle>}
    libraryId={props.libraryId}
    info={props.info}
    editing={props.editing}
    visible={props.visible}
    onCommitted={props.onCommitted}
    onExport={props.onExport}
    onPlugins={props.onPlugins ?? (() => undefined)}
  />;
});
