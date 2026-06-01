module.exports = {
  loadTensorflowModel: jest.fn().mockResolvedValue({
    run: jest.fn().mockResolvedValue([new Float32Array(512).fill(0.1)]),
  }),
};
