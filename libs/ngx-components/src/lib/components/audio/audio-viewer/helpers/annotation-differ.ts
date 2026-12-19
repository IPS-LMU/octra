import {
  AnnotationAnySegment,
  ASRContext,
  OctraAnnotation,
  OctraAnnotationAnyLevel,
  OctraAnnotationEvent,
  OctraAnnotationLink,
  OctraAnnotationSegment,
  OItem,
} from '@octra/annotation';

export interface AnnotationChange {
  type: 'add' | 'remove' | 'change';
  affectedLevelID: number;
  level?: {
    old?: OctraAnnotationAnyLevel<OctraAnnotationSegment>;
    new?: OctraAnnotationAnyLevel<OctraAnnotationSegment>;
  };
  item?: {
    old?: AnnotationAnySegment;
    new?: AnnotationAnySegment;
  };
  link?: {
    old?: OctraAnnotationLink;
    new?: OctraAnnotationLink;
  };
}

function areItemsEqual(oldItem: AnnotationAnySegment, newItem: AnnotationAnySegment): boolean {
  if (oldItem.type !== newItem.type) {
    return false;
  }

  if (oldItem.type === 'segment' && newItem.type === 'segment') {
    return (oldItem as OctraAnnotationSegment).isEqualWith(newItem as OctraAnnotationSegment);
  }
  if (oldItem.type === 'event' && newItem.type === 'event') {
    return (oldItem as OctraAnnotationEvent).isEqualWith(newItem as OctraAnnotationEvent);
  }
  if (oldItem.type === 'item' && newItem.type === 'item') {
    return (oldItem as OItem).isEqualWith(newItem as OItem);
  }

  throw new Error("Can't find correct item instance");
}

/**
 * Computes differences between two OctraAnnotation instances in O(N) time
 * using Map/Set lookups instead of nested O(N²) array scans.
 */
export function diffAnnotations(
  oldAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined,
  newAnnotation: OctraAnnotation<ASRContext, OctraAnnotationSegment> | undefined,
): AnnotationChange[] {
  if (!oldAnnotation || !newAnnotation) {
    return [];
  }

  const result: AnnotationChange[] = [];

  const newLevelsById = new Map<number, OctraAnnotationAnyLevel<OctraAnnotationSegment>>();
  for (const level of newAnnotation.levels) {
    newLevelsById.set(level.id, level);
  }

  const matchedLevelIds = new Set<number>();

  // Compare existing levels and their items
  for (const oldLevel of oldAnnotation.levels) {
    const newLevel = newLevelsById.get(oldLevel.id);

    if (!newLevel) {
      result.push({
        type: 'remove',
        affectedLevelID: oldLevel.id,
        level: {
          old: oldLevel,
          new: undefined,
        },
      });
      continue;
    }

    matchedLevelIds.add(oldLevel.id);

    const newItemsById = new Map<number, AnnotationAnySegment>();
    for (const newItem of newLevel.items) {
      newItemsById.set(newItem.id, newItem);
    }

    const matchedItemIds = new Set<number>();

    for (const oldItem of oldLevel.items) {
      const found = newItemsById.get(oldItem.id);
      if (found) {
        matchedItemIds.add(oldItem.id);
        if (!areItemsEqual(oldItem, found)) {
          result.push({
            type: 'change',
            affectedLevelID: newLevel.id,
            level: {
              old: newLevel,
              new: newLevel,
            },
            item: {
              old: oldItem,
              new: found,
            },
          });
        }
      } else {
        result.push({
          type: 'remove',
          affectedLevelID: newLevel.id,
          item: {
            old: oldItem,
            new: undefined,
          },
        });
      }
    }

    // Any items in newLevel not present in oldLevel were added
    for (const newItem of newLevel.items) {
      if (!matchedItemIds.has(newItem.id)) {
        result.push({
          type: 'add',
          affectedLevelID: newLevel.id,
          item: {
            old: undefined,
            new: newItem,
          },
          level: {
            old: newLevel,
            new: newLevel,
          },
        });
      }
    }
  }

  // Newly added levels
  for (const newLevel of newAnnotation.levels) {
    if (!matchedLevelIds.has(newLevel.id)) {
      result.push({
        type: 'add',
        affectedLevelID: newLevel.id,
        level: {
          old: undefined,
          new: newLevel,
        },
      });
    }
  }

  // Compare links in O(L)
  const newLinksById = new Map<number, OctraAnnotationLink>();
  for (const link of newAnnotation.links) {
    newLinksById.set(link.id, link);
  }

  const matchedLinkIds = new Set<number>();

  for (const oldLink of oldAnnotation.links) {
    const found = newLinksById.get(oldLink.id);
    if (found) {
      matchedLinkIds.add(oldLink.id);
      if (oldLink.link.fromID !== found.link.fromID || oldLink.link.toID !== found.link.toID) {
        result.push({
          type: 'change',
          affectedLevelID: -1,
          link: {
            old: oldLink,
            new: found,
          },
        });
      }
    }
  }

  for (const newLink of newAnnotation.links) {
    if (!matchedLinkIds.has(newLink.id)) {
      result.push({
        type: 'add',
        affectedLevelID: -1,
        link: {
          old: undefined,
          new: newLink,
        },
      });
    }
  }

  return result;
}
