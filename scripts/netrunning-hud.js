/**
 * NetrunningHUD — a floating Application window for Cyberpunk RED netrunners.
 *
 * Displays:
 *   • NET action counter (tied to combat turns)
 *   • Interface ability rolls (Scanner, Backdoor, Cloak, etc.)
 *   • Installed programs with rez / de-rez controls
 *   • Rezzed programs with ATK / DMG / DEF rolls and REZ tracking
 *
 * Rolls are delegated to the system's own actor-sheet handlers so that
 * every modifier, dialog, and chat card works exactly as in the character
 * sheet — without re-implementing any CPR internals.
 */

const MODULE_ID = "netrunning-module";
const FLAG_ACTIONS = "netActionsRemaining";

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Return the number of NET actions a netrunner gets per turn.
 * Rule: ceil(Interface rank / 2), minimum 1.
 * Falls back to 3 if no net role is configured.
 */
function calcNetActionsMax(actor) {
  const netRoleItem = _getNetRoleItem(actor);
  if (!netRoleItem) return 3;
  const rank = parseInt(netRoleItem.system.rank ?? 0, 10);
  return Math.max(1, Math.ceil(rank / 2));
}

function _getNetRoleItem(actor) {
  return (
    actor.itemTypes?.role?.find(
      (r) => r.id === actor.system?.roleInfo?.activeNetRole
    ) ?? null
  );
}

// ── NetrunningHUD ─────────────────────────────────────────────────────────────

export class NetrunningHUD extends Application {
  /**
   * @param {Actor} actor  The character actor that opened this HUD.
   * @param {object} [options]
   */
  constructor(actor, options = {}) {
    super(options);
    this.actor = actor;

    // Keep a reference so hooks can reach us.
    NetrunningHUD._instances.set(actor.id, this);
  }

  /** Map<actorId, NetrunningHUD> – at most one open HUD per actor. */
  static _instances = new Map();

  /**
   * Open (or bring to front) the HUD for a given actor.
   * @param {Actor} actor
   * @returns {NetrunningHUD}
   */
  static openFor(actor) {
    if (NetrunningHUD._instances.has(actor.id)) {
      const existing = NetrunningHUD._instances.get(actor.id);
      if (existing.rendered) {
        existing.bringToTop();
        return existing;
      }
    }
    const hud = new NetrunningHUD(actor);
    hud.render(true);
    return hud;
  }

  /** @override */
  static get defaultOptions() {
    return foundry.utils.mergeObject(super.defaultOptions, {
      id: "netrunning-hud",
      title: "Netrunning HUD",
      template: `modules/${MODULE_ID}/templates/netrunning-hud.hbs`,
      classes: ["netrunning-hud"],
      width: 640,
      height: "auto",
      resizable: true,
      scrollY: [".nr-programs-body"],
    });
  }

  /** @override */
  get title() {
    return `Netrunning — ${this.actor.name}`;
  }

  /** @override */
  async getData() {
    const actor = this.actor;
    const cyberdeck = actor.getEquippedCyberdeck?.() ?? null;
    const netRoleItem = _getNetRoleItem(actor);

    const netActionsMax = calcNetActionsMax(actor);
    const netActionsRemaining =
      actor.getFlag(MODULE_ID, FLAG_ACTIONS) ?? netActionsMax;

    // Build interface abilities list from CONFIG.CPR (set by the system).
    const rawAbilities = CONFIG.CPR?.interfaceAbilities ?? {};
    const interfaceAbilities = Object.entries(rawAbilities).map(
      ([key, locKey]) => ({
        key,
        label: game.i18n.localize(locKey),
      })
    );
    // Add Speed & Defense (not in interfaceAbilities config but shown in CPR sheet)
    interfaceAbilities.push({
      key: "speed",
      label: game.i18n.localize("CPR.global.generic.speed"),
    });
    interfaceAbilities.push({
      key: "defense",
      label: game.i18n.localize("CPR.global.generic.defense"),
    });

    // Programs from the cyberdeck's computed getters.
    const installedPrograms = cyberdeck
      ? (cyberdeck.system.installedPrograms ?? [])
      : [];
    const rezzedPrograms = cyberdeck
      ? (cyberdeck.system.rezzedPrograms ?? [])
      : [];

    // Enrich installed programs with extra display flags.
    const enrichedInstalled = installedPrograms.map((p) => {
      const cls = p.system.class;
      const isBlackIce = cls === "blackice";
      const isBoosterOrDefender = cls === "booster" || cls === "defender";
      return {
        id: p.id,
        name: p.name,
        cls,
        isBlackIce,
        isBoosterOrDefender,
        isRezzed: p.system.isRezzed,
        hasDamage: !!(p.system.damage?.standard),
        atk: p.system.atk,
        def: p.system.def,
        per: p.system.per,
        spd: p.system.spd,
        rezValue: p.system.rez?.value ?? 0,
        rezMax: p.system.rez?.max ?? 0,
      };
    });

    const enrichedRezzed = rezzedPrograms.map((p) => {
      const cls = p.system.class;
      const isBlackIce = cls === "blackice";
      return {
        id: p.id,
        name: p.name,
        cls,
        isBlackIce,
        atk: p.system.atk,
        def: p.system.def,
        per: p.system.per,
        spd: p.system.spd,
        rezValue: p.system.rez?.value ?? 0,
        rezMax: p.system.rez?.max ?? 0,
        rezAboveZero: (p.system.rez?.value ?? 0) > 0,
        hasDamage: !!(p.system.damage?.standard),
      };
    });

    // Active combat info.
    const combatant = game.combat?.combatants?.find(
      (c) => c.actor?.id === actor.id
    );
    const isActiveTurn =
      game.combat?.started &&
      game.combat.combatant?.actor?.id === actor.id;

    return {
      actor,
      cyberdeck,
      cyberdeckId: cyberdeck?.id ?? "",
      netRoleItem,
      netActionsMax,
      netActionsRemaining,
      actionsArray: Array.from({ length: netActionsMax }, (_, i) => i < netActionsRemaining),
      interfaceAbilities,
      installedPrograms: enrichedInstalled,
      rezzedPrograms: enrichedRezzed,
      hasCyberdeck: !!cyberdeck,
      isActiveTurn,
      isGM: game.user.isGM,
    };
  }

  /** @override */
  activateListeners(html) {
    super.activateListeners(html);

    // ── Interface ability rolls ──────────────────────────────────────────────
    html.find(".nr-interface-ability").click(async (event) => {
      event.preventDefault();
      if (!this._canAct(html)) return;
      const sheet = this.actor.sheet;
      if (sheet?._onRoll) {
        await this._consumeNetAction();
        await sheet._onRoll(event);
        this.render(false);
      }
    });

    // ── Cyberdeck program rolls (ATK / DMG / DEF on installed / rezzed) ──────
    html.find(".nr-program-roll").click(async (event) => {
      event.preventDefault();
      if (!this._canAct(html)) return;
      const sheet = this.actor.sheet;
      if (sheet?._onRoll) {
        await this._consumeNetAction();
        await sheet._onRoll(event);
        this.render(false);
      }
    });

    // ── Program execution (rez / de-rez / reduce-rez / reset-rez) ───────────
    html.find(".nr-program-execution").click(async (event) => {
      event.preventDefault();
      const executionType = event.currentTarget.dataset.executionType;
      // Rez / de-rez count as a NET action.
      const costAction = executionType === "rez" || executionType === "derez";
      if (costAction && !this._canAct(html)) return;
      const sheet = this.actor.sheet;
      if (sheet?._cyberdeckProgramExecution) {
        if (costAction) await this._consumeNetAction();
        await sheet._cyberdeckProgramExecution(event);
        this.render(false);
      }
    });

    // ── NET action counter controls ──────────────────────────────────────────
    html.find(".nr-use-action").click(async (event) => {
      event.preventDefault();
      await this._consumeNetAction();
    });

    html.find(".nr-reset-actions").click(async (event) => {
      event.preventDefault();
      const max = calcNetActionsMax(this.actor);
      await this.actor.setFlag(MODULE_ID, FLAG_ACTIONS, max);
      this.render(false);
    });

    // ── View program item ────────────────────────────────────────────────────
    html.find(".nr-item-view").click((event) => {
      event.preventDefault();
      const itemId = event.currentTarget.closest("[data-item-id]")?.dataset.itemId;
      if (!itemId) return;
      const item = this.actor.items.get(itemId);
      item?.sheet?.render(true);
    });
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  /** Returns true if at least 1 NET action remains (or we are not in combat). */
  _canAct(html) {
    const remaining =
      this.actor.getFlag(MODULE_ID, FLAG_ACTIONS) ??
      calcNetActionsMax(this.actor);
    if (game.combat?.started && remaining <= 0) {
      ui.notifications.warn(
        game.i18n.localize("NR.warnings.noNetActionsRemaining")
      );
      return false;
    }
    return true;
  }

  /** Decrement the NET action counter. */
  async _consumeNetAction() {
    if (!game.combat?.started) return;
    const current =
      this.actor.getFlag(MODULE_ID, FLAG_ACTIONS) ??
      calcNetActionsMax(this.actor);
    const next = Math.max(0, current - 1);
    await this.actor.setFlag(MODULE_ID, FLAG_ACTIONS, next);
    this.render(false);
  }

  /** Called by global hooks when this actor's data changes. */
  onActorUpdate() {
    if (this.rendered) this.render(false);
  }

  /** Clean up instance registry on close. */
  async close(options = {}) {
    NetrunningHUD._instances.delete(this.actor.id);
    return super.close(options);
  }
}

// ── Combat hooks (module-level, registered once) ─────────────────────────────

/**
 * Reset NET actions for the actor whose turn just started.
 */
Hooks.on("combatTurn", async (combat, _updateData, _opts) => {
  const combatant = combat.combatant;
  if (!combatant?.actor) return;
  const actor = combatant.actor;
  const max = calcNetActionsMax(actor);
  await actor.setFlag(MODULE_ID, FLAG_ACTIONS, max);
  // Refresh HUD if open for this actor.
  NetrunningHUD._instances.get(actor.id)?.onActorUpdate();
});

Hooks.on("combatRound", async (combat, _updateData, _opts) => {
  // Also reset when combat moves to a new round (covers edge cases).
  const combatant = combat.combatant;
  if (!combatant?.actor) return;
  const actor = combatant.actor;
  const max = calcNetActionsMax(actor);
  await actor.setFlag(MODULE_ID, FLAG_ACTIONS, max);
  NetrunningHUD._instances.get(actor.id)?.onActorUpdate();
});

/** Refresh any open HUD when the actor or its items update. */
Hooks.on("updateActor", (actor) => {
  NetrunningHUD._instances.get(actor.id)?.onActorUpdate();
});

Hooks.on("updateItem", (item) => {
  const actorId = item.parent?.id;
  if (actorId) NetrunningHUD._instances.get(actorId)?.onActorUpdate();
});

Hooks.on("createItem", (item) => {
  const actorId = item.parent?.id;
  if (actorId) NetrunningHUD._instances.get(actorId)?.onActorUpdate();
});

Hooks.on("deleteItem", (item) => {
  const actorId = item.parent?.id;
  if (actorId) NetrunningHUD._instances.get(actorId)?.onActorUpdate();
});

/** Refresh HUDs when combat starts, ends, or the active combatant changes. */
Hooks.on("updateCombat", () => {
  for (const hud of NetrunningHUD._instances.values()) {
    if (hud.rendered) hud.render(false);
  }
});

Hooks.on("deleteCombat", () => {
  for (const hud of NetrunningHUD._instances.values()) {
    if (hud.rendered) hud.render(false);
  }
});
