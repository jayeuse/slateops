/** The three pictures of the plain Connection builder. */
export type ConnectionShape = "one-to-one" | "one-to-many" | "many-to-many";

/** What `createDepartmentLink` needs: which module holds the link and how. */
export type ConnectionPlan = {
  ownerIsOpened: boolean;
  multipleTargets: boolean;
  multipleSources: boolean;
};

/**
 * The picture a pair of cardinality choices draws. "Each opened record picks
 * several targets, each target belongs to one opened record" is still "one to
 * many", seen from the other side.
 */
export function connectionShape(
  multipleTargets: boolean,
  multipleSources: boolean,
): ConnectionShape {
  if (multipleTargets && multipleSources) return "many-to-many";
  if (!multipleTargets && !multipleSources) return "one-to-one";
  return "one-to-many";
}

/**
 * The link to create. The link is stored on the module that holds the "many",
 * whichever module the builder was opened from: when the opened module is the
 * "one" of a one-to-many, the link goes on the other module.
 */
export function connectionPlan(
  multipleTargets: boolean,
  multipleSources: boolean,
): ConnectionPlan {
  if (multipleTargets && !multipleSources) {
    return {
      ownerIsOpened: false,
      multipleTargets: false,
      multipleSources: true,
    };
  }
  return { ownerIsOpened: true, multipleTargets, multipleSources };
}

/** The words under a picture, with the real module names. */
export function connectionCaption(
  shape: ConnectionShape,
  openedName: string,
  targetName: string,
  /** True when the opened module is the "one" of a one-to-many. */
  openedHoldsOne: boolean,
): {
  left: string;
  leftCount: "one" | "many";
  right: string;
  rightCount: "one" | "many";
} {
  if (shape === "one-to-one") {
    return {
      left: openedName,
      leftCount: "one",
      right: targetName,
      rightCount: "one",
    };
  }
  if (shape === "many-to-many") {
    return {
      left: openedName,
      leftCount: "many",
      right: targetName,
      rightCount: "many",
    };
  }
  return openedHoldsOne
    ? {
        left: openedName,
        leftCount: "one",
        right: targetName,
        rightCount: "many",
      }
    : {
        left: targetName,
        leftCount: "one",
        right: openedName,
        rightCount: "many",
      };
}
