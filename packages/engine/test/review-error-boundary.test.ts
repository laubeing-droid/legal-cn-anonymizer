import test from 'node:test';
import {verifyReviewErrorBoundary} from '../tools/verify-review-error-boundary.ts';
test('actual review HTTP errors contain stable codes and never reflect submitted private values',()=>verifyReviewErrorBoundary());
