module.exports = {
  configure: jest.fn().mockImplementation((config, callback) => callback('BG_FETCH_RESULT_NEW_DATA')),
  start: jest.fn(),
  stop: jest.fn(),
  status: jest.fn(),
  finish: jest.fn(),
  registerHeadlessTask: jest.fn(),
  STATUS_RESTRICTED: 0,
  STATUS_DENIED: 1,
  STATUS_AVAILABLE: 2,
};
