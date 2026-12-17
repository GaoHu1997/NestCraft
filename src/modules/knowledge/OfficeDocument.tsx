import { forwardRef } from 'react';
import type { KnowledgeFileInfo } from '@/api';
import { OnlyOfficeDocument } from './OnlyOfficeDocument';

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

export const OfficeDocument = forwardRef<OfficeDocumentHandle, Props>(function OfficeDocument(props, ref) {
  return <OnlyOfficeDocument
    {...props}
    ref={ref}
    onPlugins={props.onPlugins ?? (() => undefined)}
  />;
});
