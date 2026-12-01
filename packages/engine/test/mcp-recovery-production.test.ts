import {test} from 'node:test';
import {verifyMcpRecovery} from '../tools/verify-mcp-recovery.ts';
test('official SDK actual NER/HTTP signing survives process death before settle and rejects tampered plan/input/output/signature',verifyMcpRecovery);
