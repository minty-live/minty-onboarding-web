// The horizontal step tiles across the top of the wizard. Extracted verbatim from
// OnboardingApp -- presentational, no state of its own beyond the overflow measurement.
//
// The label marquee is the only non-obvious part: a tile whose text overflows gets an
// `is-overflow` class and a `--scroll-end` custom property, remeasured on resize, so the CSS
// can scroll it rather than truncating a step name to something unreadable.

import { useEffect, useRef, type CSSProperties } from "react";
import Icon from "./Icon";
import type { DisplayStep } from "../lib/types";

type StepperProps = {
  current: number;
  maxReached: number;
  displaySteps: DisplayStep[];
  onClick: (stepId: number) => void;
};

export default function Stepper({ current, onClick, maxReached, displaySteps }: StepperProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Captured once. The ResizeObserver callback below runs after this effect returns,
    // and by then `ref.current` could in principle be null -- reading the captured
    // element instead is what the checker was asking for at this line.
    const el = ref.current;
    if (!el) return;
    const check = () => {
      el.querySelectorAll<HTMLElement>(".step .label").forEach((label) => {
        if (getComputedStyle(label).display === "none") return;
        const inner = label.querySelector<HTMLElement>(".label-inner");
        if (!inner) return;
        const overflow = inner.scrollWidth - label.clientWidth;
        if (overflow > 1) {
          label.classList.add("is-overflow");
          inner.style.setProperty("--scroll-end", -overflow - 8 + "px");
        } else {
          label.classList.remove("is-overflow");
          inner.style.removeProperty("--scroll-end");
        }
      });
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    window.addEventListener("resize", check);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", check);
    };
  }, [current, maxReached]);

  // "All Set" (9) is the end of onboarding: there is nowhere left to go, so the rail is not
  // drawn at all (user, 2026-12-11). The screen's own "Go to <step>" links (returnToStep)
  // stay the one way back when finalize refuses.
  if (current === 9) return null;

  return (
    <div
      className="stepper"
      ref={ref}
      data-screen-label="Stepper"
      style={{ "--step-count": displaySteps.length } as CSSProperties}
    >
      {displaySteps.map((d) => {
        const isActive = d.ids.includes(current);
        const isDone = d.ids.every((i) => current > i);
        const status = isDone ? "done" : isActive ? "active" : "todo";
        const firstId = d.ids[0];
        const reachable = firstId <= maxReached;
        const clickable = reachable;
        // For a grouped tile (e.g. Petty Cash = steps 5,6,7), land on the
        // sub-step the user was actually on rather than always the first: the
        // current sub-step if we're inside the group, otherwise the furthest
        // reached sub-step (clamped to the group), falling back to firstId.
        const targetId = d.ids.includes(current)
          ? current
          : (d.ids.filter((i) => i <= maxReached).pop() ?? firstId);
        return (
          <div
            key={d.ids[0]}
            data-step-key={d.ids[0]}
            className={
              "step " + status + (reachable ? "" : " locked") + (clickable ? "" : " not-clickable")
            }
            onClick={() => clickable && onClick(targetId)}
            title={reachable ? undefined : "Complete the previous steps first"}
          >
            {(isDone || !reachable) && (
              <span className="num">{isDone ? <Icon.Check /> : <Icon.Lock />}</span>
            )}
            <span className="label label-full">
              <span className="label-inner">{d.label}</span>
            </span>
            <span className="label label-tiny">
              <span className="label-inner">{d.tiny}</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
