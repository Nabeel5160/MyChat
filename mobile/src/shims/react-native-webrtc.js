/**
 * Safe stub used when Metro is started for Expo Go.
 * The real native module throws if WebRTCModule is missing (undefined !== null).
 */
const notAvailable = () => {
  throw new Error('WebRTC is not available in Expo Go. Use an EAS development build.');
};

module.exports = {
  RTCPeerConnection: null,
  RTCSessionDescription: null,
  RTCIceCandidate: null,
  RTCView: null,
  mediaDevices: null,
  registerGlobals: () => {},
  permissions: { request: notAvailable, check: notAvailable },
};
