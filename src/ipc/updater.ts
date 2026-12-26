/* Typed wrappers for core/src/ipc/updater.rs and the updater's commands in desktop/src/commands.rs,
   same names as the Rust commands. */
import { invoke } from "@tauri-apps/api/core";

export const lanes = ["stable", "beta", "canary"] as const;
export type Lane = (typeof lanes)[number];
/** The downloaded update's version, waiting for the restart; Rust's `update-ready` event says when it changes. */
export const pending_update = () => invoke<string | null>("pending_update");
export const install_update = () => invoke<void>("install_update");
/** Checks now: the downloaded update's version, null when up to date. */
export const check_for_updates = () => invoke<string | null>("check_for_updates");
export const update_lane = () => invoke<Lane>("update_lane");
/** config.toml's `[updates] folder`, read next to the lane; null: the lane alone. */
export const update_folder = () => invoke<string | null>("update_folder");
export const set_update_lane = (lane: Lane) => invoke<void>("set_update_lane", { lane });
