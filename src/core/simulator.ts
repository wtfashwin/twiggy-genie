/**
 * Order lifecycle simulator.
 *
 * The schedule is fixed at placement and status is derived from the clock,
 * so there is no background worker: any process can answer "where is my
 * order" from the stored schedule and the current time.
 */

export const LIFECYCLE = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type LifecycleStatus = (typeof LIFECYCLE)[number];
export type OrderStatus = LifecycleStatus | "CANCELLED";

export interface Schedule {
  /** Real seconds that represent one simulated minute. Stored so old orders keep their pace. */
  secondsPerSimMinute: number;
  placedAt: string;
  acceptedAt: string;
  preparingAt: string;
  outForDeliveryAt: string;
  deliveredAt: string;
}

/** One simulated minute per step after PLACED. A fact about the lifecycle, so it is not a setting. */
export const MIN_DELIVERY_MINUTES = LIFECYCLE.length - 1;

/**
 * Acceptance and the kitchen start fall inside the prep time, so the order arrives exactly at the quoted ETA
 * (prep + travel, never below MIN_DELIVERY_MINUTES: computeEta floors the quote the same way). Food leaves at
 * minute 3 or later and at least a minute before delivery, so a tracker sees every state.
 */
export function buildSchedule(placedAt: Date, prepMinutes: number, travelMinutes: number, secondsPerSimMinute: number): Schedule {
  const at = (simMinutes: number) => new Date(placedAt.getTime() + simMinutes * secondsPerSimMinute * 1000).toISOString();
  const total = Math.max(prepMinutes + travelMinutes, MIN_DELIVERY_MINUTES);
  return {
    secondsPerSimMinute,
    placedAt: placedAt.toISOString(),
    acceptedAt: at(1),
    preparingAt: at(2),
    outForDeliveryAt: at(Math.min(Math.max(prepMinutes, 3), total - 1)),
    deliveredAt: at(total),
  };
}

const STATUS_TIME: Record<LifecycleStatus, keyof Schedule> = {
  PLACED: "placedAt",
  ACCEPTED: "acceptedAt",
  PREPARING: "preparingAt",
  OUT_FOR_DELIVERY: "outForDeliveryAt",
  DELIVERED: "deliveredAt",
};

export interface DerivedStatus {
  status: OrderStatus;
  timeline: { status: OrderStatus; at: string }[];
  /** Simulated minutes until delivery; 0 once delivered or cancelled. */
  etaRemainingMinutes: number;
  canCancel: boolean;
  /** Refund share if cancelled now: 1 before PREPARING, 0.5 during it, 0 after. */
  refundShareIfCancelled: 0 | 0.5 | 1;
}

function lifecycleAt(schedule: Schedule, when: Date): LifecycleStatus {
  let current: LifecycleStatus = "PLACED";
  for (const status of LIFECYCLE) {
    if (new Date(schedule[STATUS_TIME[status]] as string).getTime() <= when.getTime()) current = status;
  }
  return current;
}

export function refundShare(status: OrderStatus): 0 | 0.5 | 1 {
  if (status === "PLACED" || status === "ACCEPTED") return 1;
  if (status === "PREPARING") return 0.5;
  return 0;
}

/**
 * Milliseconds until the derived view can next change: the next simulated-minute boundary
 * before delivery. Every status time is a whole number of simulated minutes after placement,
 * so status changes land on these boundaries too. 0 once delivered.
 */
export function msUntilNextChange(schedule: Schedule, now: Date): number {
  const minuteMs = schedule.secondsPerSimMinute * 1000;
  const msLeft = new Date(schedule.deliveredAt).getTime() - now.getTime();
  if (msLeft <= 0) return 0;
  return msLeft % minuteMs || minuteMs;
}

export function deriveStatus(schedule: Schedule, now: Date, cancelledAt?: Date | null): DerivedStatus {
  const effectiveNow = cancelledAt && cancelledAt.getTime() < now.getTime() ? cancelledAt : now;
  const reached = lifecycleAt(schedule, effectiveNow);
  const timeline: DerivedStatus["timeline"] = [];
  for (const status of LIFECYCLE) {
    const at = schedule[STATUS_TIME[status]] as string;
    if (new Date(at).getTime() <= effectiveNow.getTime()) timeline.push({ status, at });
  }
  if (cancelledAt && cancelledAt.getTime() <= now.getTime()) {
    timeline.push({ status: "CANCELLED", at: cancelledAt.toISOString() });
    return { status: "CANCELLED", timeline, etaRemainingMinutes: 0, canCancel: false, refundShareIfCancelled: 0 };
  }
  const msLeft = new Date(schedule.deliveredAt).getTime() - now.getTime();
  const etaRemainingMinutes = Math.max(0, Math.ceil(msLeft / (schedule.secondsPerSimMinute * 1000)));
  const canCancel = reached === "PLACED" || reached === "ACCEPTED" || reached === "PREPARING";
  return { status: reached, timeline, etaRemainingMinutes, canCancel, refundShareIfCancelled: refundShare(reached) };
}
