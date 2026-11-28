"use strict";

// Pure attendance rules. Persistence, identity verification and delivery to
// CV Web must be provided by a transactional, authenticated caller.
const NEXT = Object.freeze({
  OFF: Object.freeze({ CLOCK_IN: "WORKING" }),
  WORKING: Object.freeze({ BREAK_START: "ON_BREAK", CLOCK_OUT: "OFF" }),
  ON_BREAK: Object.freeze({ BREAK_END: "WORKING", CLOCK_OUT: "OFF" })
});

function transition(currentState, action) {
  if (!Object.hasOwn(NEXT, currentState)) {
    throw new TypeError("Unknown attendance state");
  }
  if (typeof action !== "string" || !Object.hasOwn(NEXT[currentState], action)) {
    const error = new Error("Attendance action is not valid for the current state");
    error.code = "INVALID_ATTENDANCE_TRANSITION";
    throw error;
  }
  const nextState = NEXT[currentState][action];
  return { previousState: currentState, action, nextState };
}

function actionsFor(currentState) {
  if (!Object.hasOwn(NEXT, currentState)) throw new TypeError("Unknown attendance state");
  return Object.keys(NEXT[currentState]);
}

module.exports = { transition, actionsFor };
