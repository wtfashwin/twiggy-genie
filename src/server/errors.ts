export type ErrorCode =
  | "INVALID_INPUT"
  | "WRONG_PASSWORD"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "BOT_DETECTED"
  | "NOT_FOUND"
  | "RATE_LIMITED"
  | "PAYLOAD_TOO_LARGE"
  | "PROFILE_MISSING"
  | "RESTAURANT_NOT_FOUND"
  | "DISH_NOT_FOUND"
  | "ORDER_NOT_FOUND"
  | "ALLERGEN_CONFLICT"
  | "DIET_CONFLICT"
  | "RESTAURANT_CLOSED"
  | "OUT_OF_STOCK"
  | "OUT_OF_DELIVERY_AREA"
  | "CART_RESTAURANT_CONFLICT"
  | "CONSTRAINT_VIOLATION"
  | "QUANTITY_LIMIT"
  | "SWAP_NEEDS_ONE_DISH"
  | "NOT_IN_CART"
  | "CART_EMPTY"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_NOT_FOUND"
  | "CONFIRMATION_USED"
  | "CONFIRMATION_EXPIRED"
  | "CART_CHANGED"
  | "RECONFIRMATION_REQUIRED"
  | "CANNOT_CANCEL"
  | "ALREADY_CANCELLED"
  | "GROUP_NOT_FOUND"
  | "GROUP_FULL"
  | "ALREADY_IN_GROUP"
  | "GROUP_CLOSED"
  | "LLM_UNAVAILABLE"
  | "LLM_QUOTA_EXHAUSTED"
  | "INTERNAL";

/** An expected business-rule failure. Its message and hint are written for the agent that called the tool. */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, options: { hint?: string; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.hint = options.hint;
    this.details = options.details ?? {};
  }

  toJSON(): Record<string, unknown> {
    return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}), ...this.details };
  }
}

export const HTTP_STATUS: Record<ErrorCode, number> = {
  INVALID_INPUT: 400,
  WRONG_PASSWORD: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  BOT_DETECTED: 403,
  NOT_FOUND: 404,
  RATE_LIMITED: 429,
  PAYLOAD_TOO_LARGE: 413,
  PROFILE_MISSING: 409,
  RESTAURANT_NOT_FOUND: 404,
  DISH_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  ALLERGEN_CONFLICT: 422,
  DIET_CONFLICT: 422,
  RESTAURANT_CLOSED: 409,
  OUT_OF_STOCK: 409,
  OUT_OF_DELIVERY_AREA: 422,
  CART_RESTAURANT_CONFLICT: 409,
  CONSTRAINT_VIOLATION: 422,
  QUANTITY_LIMIT: 422,
  SWAP_NEEDS_ONE_DISH: 422,
  NOT_IN_CART: 404,
  CART_EMPTY: 409,
  CONFIRMATION_REQUIRED: 422,
  CONFIRMATION_NOT_FOUND: 404,
  CONFIRMATION_USED: 409,
  CONFIRMATION_EXPIRED: 410,
  CART_CHANGED: 409,
  RECONFIRMATION_REQUIRED: 409,
  CANNOT_CANCEL: 409,
  ALREADY_CANCELLED: 409,
  GROUP_NOT_FOUND: 404,
  GROUP_FULL: 409,
  ALREADY_IN_GROUP: 409,
  GROUP_CLOSED: 409,
  LLM_UNAVAILABLE: 503,
  LLM_QUOTA_EXHAUSTED: 429,
  INTERNAL: 500,
};
