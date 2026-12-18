import { cleanupTestData } from './cleanup';
import { MONGO_URL } from './helpers';

export default () => cleanupTestData(MONGO_URL);
