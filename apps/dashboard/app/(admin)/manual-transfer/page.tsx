'use client';

import { ManualTransferQueue } from '../../../components/operations/ManualTransferQueue';

/** Compatibility route; the Workspace drawer uses the same transfer review. */
export default function ManualTransferPage() {
  return <ManualTransferQueue />;
}
