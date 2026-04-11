/**
 * netrunning-module/scripts/module.js
 *
 * Entry point for the Netrunning HUD module for Foundry VTT v12 + Cyberpunk RED v0.92.x.
 *
 * Responsibilities:
 *   1. Register the HBS template.
 *   2. Add a "Netrunning Mode" toggle button to the left scene-controls toolbar.
 *   3. When clicked, open (or bring to front) a NetrunningHUD window for the
 *      player's owned character actor.
 *   4. Provide a socket channel so the GM can open a HUD for any player.
 */

import { NetrunningHUD } from "./netrunning-hud.js";

const MODULE_ID = "netrunning-module";
const SOCKET_NAME = `module.${MODULE_ID}`;

// ── init ──────────────────────────────────────────────────────────────────────

Hooks.once("init", () => {
  // Pre-load the HUD template so it is cached before first render.
  loadTemplates([`modules/${MODULE_ID}/templates/netrunning-hud.hbs`]);

  console.log(`${MODULE_ID} | Netrunning HUD module initialized.`);
});

// ── ready ─────────────────────────────────────────────────────────────────────

Hooks.once("ready", () => {
  // Register socket listener for GM → player HUD open requests.
  game.socket.on(SOCKET_NAME, (data) => {
    if (data.action === "openHUD" && data.actorId) {
      const actor = game.actors.get(data.actorId);
      // Only open for the player who owns this actor.
      if (actor && actor.isOwner && !game.user.isGM) {
        NetrunningHUD.openFor(actor);
      }
    }
  });
});

// ── Scene Controls (left toolbar) ─────────────────────────────────────────────

Hooks.on("getSceneControlButtons", (controls) => {
  // In Foundry v12 the controls array contains objects with a `tools` array.
  // We add our button as a tool inside the "token" layer controls.
  const tokenLayer = controls.find((c) => c.name === "token");
  if (!tokenLayer) return;

  tokenLayer.tools.push({
    name: "netrunning",
    title: "Netrunning Mode",
    icon: "fas fa-network-wired",
    button: true,
    onClick: () => _onNetrunningButtonClick(),
    // visible to every user (players see their own actor's HUD)
  });
});

// ── Button handler ─────────────────────────────────────────────────────────────

/**
 * Called when a user clicks the Netrunning Mode toolbar button.
 *
 * For players     → open the HUD for their primary owned character.
 * For the GM      → open a dialog to choose which actor to open the HUD for.
 */
async function _onNetrunningButtonClick() {
  if (game.user.isGM) {
    await _gmChooseActor();
  } else {
    const actor = _getPlayerActor();
    if (!actor) {
      ui.notifications.warn(
        "Netrunning HUD: you do not have an owned character actor."
      );
      return;
    }
    NetrunningHUD.openFor(actor);
  }
}

/**
 * Return the first character/mook actor the current user owns, or null.
 * Prefers actors that have a cyberdeck equipped.
 */
function _getPlayerActor() {
  const owned = game.actors.filter(
    (a) =>
      a.isOwner &&
      !game.user.isGM &&
      (a.type === "character" || a.type === "mook")
  );
  if (!owned.length) return null;
  // Prefer the one with a cyberdeck equipped.
  const withDeck = owned.find(
    (a) => typeof a.getEquippedCyberdeck === "function" && a.getEquippedCyberdeck()
  );
  return withDeck ?? owned[0];
}

/**
 * GM-only: show a simple selection dialog then open (or broadcast) the HUD.
 */
async function _gmChooseActor() {
  // Build list of character / mook actors in the world.
  const candidates = game.actors.filter(
    (a) => a.type === "character" || a.type === "mook"
  );
  if (!candidates.length) {
    ui.notifications.warn("Netrunning HUD: no character actors found.");
    return;
  }

  // Build a simple <select> dialog.
  const options = candidates
    .map((a) => `<option value="${a.id}">${a.name}</option>`)
    .join("");

  const content = `
    <div style="margin-bottom:8px;">
      <label><strong>Open Netrunning HUD for:</strong></label><br>
      <select id="nr-actor-select" style="width:100%;margin-top:4px;">${options}</select>
    </div>
    <div style="font-size:0.85em;color:#aaa;">
      If the actor is owned by a player, the HUD will open on their screen.
      Otherwise it opens here.
    </div>`;

  const confirmed = await Dialog.confirm({
    title: "Netrunning HUD — Select Actor",
    content,
    defaultYes: true,
    yes: (html) => html.find("#nr-actor-select").val(),
    no: () => null,
  });

  if (!confirmed) return;

  const actor = game.actors.get(confirmed);
  if (!actor) return;

  // Find a player who owns this actor (not GM).
  const ownerUser = game.users.find(
    (u) => !u.isGM && actor.testUserPermission(u, "OWNER")
  );

  if (ownerUser && ownerUser.active) {
    // Tell that player's client to open the HUD via socket.
    game.socket.emit(SOCKET_NAME, { action: "openHUD", actorId: actor.id });
    ui.notifications.info(
      `Netrunning HUD sent to ${ownerUser.name}.`
    );
  } else {
    // No active owning player — open locally for the GM.
    NetrunningHUD.openFor(actor);
  }
}
