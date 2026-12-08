// Vitest setup: jest-dom matchers + cleanup after each test.
// jsdom has no IndexedDB; the offline store (src/offline/db.js) needs one.
import 'fake-indexeddb/auto';
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => cleanup());
