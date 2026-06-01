module.exports = {
  open: jest.fn(() => ({
    executeAsync: jest.fn().mockResolvedValue({ rows: [], rowsAffected: 0 }),
    close: jest.fn(),
  })),
};
