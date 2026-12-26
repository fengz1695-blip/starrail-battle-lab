import { autoDriver, type Battle, type Driver } from '../../engine/src/index.ts';
import type { PlanStep } from './index.ts';

function autoStep(b: Battle, unit: number) {
  const own = b.defs[unit].kit.decide?.(b.ctx, unit);
  if (own) return own;
  const options = legalActions(b, unit);
  if (!options.length) throw new Error(`no legal action for ${b.defs[unit].name}`);
  return options[options.length - 1];
}

// Static engine import isolated here so replay never imports the beam-search optimizer.
import { legalActions } from '../../engine/src/index.ts';

function ultStillLegal(b: Battle, step: PlanStep): boolean {
  const def = b.defs[step.unit];
  if (!def || def.side !== 'ally') return false;
  const unit = b.st.units[step.unit];
  if (!unit || !unit.alive) return false;
  const ability = def.kit.abilities[step.ability];
  if (!ability || ability.kind !== 'ult') return false;
  return unit.energy >= (ability.energyCost ?? def.maxEnergy) - 1e-9;
}

/** Replay an optimized action plan without importing the search implementation into the UI bundle. */
export function planDriver(plan: PlanStep[]): Driver {
  let cursor = 0;
  const fallback = autoDriver();
  return {
    ults: (b, next) => {
      const cur = b.st.steps;
      while (cursor < plan.length) {
        const step = plan[cursor];
        if (step.atStep !== undefined && step.atStep < cur) cursor++;
        else break;
      }
      if (cursor >= plan.length) return fallback.ults?.(b, next) ?? [];
      const step = plan[cursor];
      if (step?.kind === 'ult' && (step.atStep === undefined || b.st.steps === step.atStep) && ultStillLegal(b, step)) {
        cursor++;
        return [{ ability: step.ability, targets: step.targets, unit: step.unit }];
      }
      return [];
    },
    action: (b, unit) => {
      const cur = b.st.steps - 1;
      while (cursor < plan.length) {
        const step = plan[cursor];
        if (step.atStep === undefined) break;
        if (step.atStep < cur || (step.atStep === cur && step.kind === 'ult')) cursor++;
        else break;
      }
      const step = plan[cursor];
      if (step?.kind === 'turn' && step.unit === unit && (step.atStep === undefined || b.st.steps - 1 === step.atStep)) {
        cursor++;
        return { ability: step.ability, targets: step.targets };
      }
      if (cursor >= plan.length) return fallback.action?.(b, unit) ?? autoStep(b, unit);
      return autoStep(b, unit);
    },
  };
}
