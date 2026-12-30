import test from 'node:test';
import {verifySigningTemporaryWrite} from '../tools/verify-signing-temporary-write.ts';
test('synthetic signing identity uses exclusive temporary writes without following a pre-existing temporary link',()=>verifySigningTemporaryWrite());
