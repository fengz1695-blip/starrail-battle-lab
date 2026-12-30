import type { BossScript } from '../bossScript.ts';
import { SET_A } from './setA.ts';
import { SET_B } from './setB.ts';
import { SET_C } from './setC.ts';
import { SET_D } from './setD.ts';
import { SET_E } from './setE.ts';
import { SET_F } from './setF.ts';
import { SET_G } from './setG.ts';

/** Every behaviour script. One file per batch; each batch follows the conventions in README.md. */
export const BOSS_SCRIPTS: readonly BossScript[] = [...SET_A, ...SET_B, ...SET_C, ...SET_D, ...SET_E, ...SET_F, ...SET_G];
