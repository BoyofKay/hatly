'use client';

import { useState } from 'react';
import { moveItem } from '../../lib/catalog/reorder';

/**
 * Drag to sort (owner request 2026-12-01), with the browser's own drag and drop — no extra library. Dragging starts only from the
 * grip handle (so clicks and text selection elsewhere in the row still work). The ↑ / ↓ buttons do the same on phones and keyboards,
 * where drag and drop is not available.
 */
export function useDragSort(ids: string[], onReorder: (newIds: string[]) => void, group = 'default') {
  const [armed, setArmed] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const move = (from: number, to: number) => {
    const next = moveItem(ids, from, to);
    if (next.join() !== ids.join()) onReorder(next);
  };

  return {
    rowProps: (id: string) => ({
      draggable: armed === id,
      'data-sort-group': group,
      onDragStart: (e: React.DragEvent) => {
        setDragging(id);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', `${group}:${id}`);
      },
      onDragOver: (e: React.DragEvent) => {
        if (!dragging || !ids.includes(dragging)) return; // only within the same list (e.g. the same category)
        e.preventDefault();
        if (over !== id) setOver(id);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        if (dragging && ids.includes(dragging)) move(ids.indexOf(dragging), ids.indexOf(id));
        setDragging(null); setOver(null); setArmed(null);
      },
      onDragEnd: () => { setDragging(null); setOver(null); setArmed(null); },
      className: `${dragging === id ? 'opacity-40' : ''} ${over === id && dragging && dragging !== id ? 'ring-2 ring-inset ring-hatly-orange/60 bg-orange-50/40' : ''}`,
    }),
    handle: (id: string, label: string) => (
      <SortHandle
        label={label}
        onArm={() => setArmed(id)}
        onDisarm={() => { if (!dragging) setArmed(null); }}
        onUp={ids.indexOf(id) > 0 ? () => move(ids.indexOf(id), ids.indexOf(id) - 1) : undefined}
        onDown={ids.indexOf(id) < ids.length - 1 ? () => move(ids.indexOf(id), ids.indexOf(id) + 1) : undefined}
      />
    ),
  };
}

function SortHandle({ label, onArm, onDisarm, onUp, onDown }: { label: string; onArm: () => void; onDisarm: () => void; onUp?: () => void; onDown?: () => void }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5 text-gray-400">
      <span
        role="img"
        aria-label={label}
        title={label}
        data-testid="drag-handle"
        onMouseDown={onArm}
        onMouseUp={onDisarm}
        className="cursor-grab rounded p-1 hover:bg-gray-100 hover:text-gray-600 active:cursor-grabbing"
      >
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden fill="currentColor">
          {[3, 7, 11].map((y) => [4, 10].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" />))}
        </svg>
      </span>
      <span className="flex flex-col leading-none">
        <button type="button" aria-label="↑" data-testid="move-up" disabled={!onUp} onClick={onUp} className="px-0.5 text-[10px] hover:text-gray-700 disabled:opacity-30">▲</button>
        <button type="button" aria-label="↓" data-testid="move-down" disabled={!onDown} onClick={onDown} className="px-0.5 text-[10px] hover:text-gray-700 disabled:opacity-30">▼</button>
      </span>
    </span>
  );
}

/** A list whose rows can be dragged (by the grip) or moved with ↑ / ↓. `onReorder` gets the complete new id order. */
export function SortableList<T extends { id: string }>({
  items,
  onReorder,
  group,
  handleLabel,
  renderRow,
}: {
  items: T[];
  onReorder: (ids: string[]) => void;
  group: string;
  handleLabel: string;
  renderRow: (item: T, sort: { rowProps: ReturnType<ReturnType<typeof useDragSort>['rowProps']>; handle: React.ReactNode }) => React.ReactNode;
}) {
  const ids = items.map((i) => i.id);
  const sort = useDragSort(ids, onReorder, group);
  return <>{items.map((item) => renderRow(item, { rowProps: sort.rowProps(item.id), handle: sort.handle(item.id, handleLabel) }))}</>;
}
