import type {AppiumLogger} from '@appium/types';
import {logger} from 'appium/support.js';

/** Plugin logger. */
export const log: AppiumLogger = logger.getLogger('GridNodePlugin');
