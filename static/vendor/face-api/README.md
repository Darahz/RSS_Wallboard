Local face-api.js setup

Place the following files to serve face-api.js and the TinyFaceDetector model locally:

1) Library file
   - static/vendor/face-api/face-api.min.js
     (Download from https://cdn.jsdelivr.net/npm/face-api.js@0.22.2/dist/face-api.min.js)

2) TinyFaceDetector model weights
   Put these files under:
   - static/vendor/face-api/weights/
   Files required (from the face-api.js weights repo):
   - tiny_face_detector_model-weights_manifest.json
   - tiny_face_detector_model-shard1 (or the shard files referenced in the manifest)

You can fetch the weights directory from:
https://cdn.jsdelivr.net/gh/justadudewhohacks/face-api.js@v0.22.2/weights/

After placing the files, the app will load face-api.js and models from /static. If a file is missing or fails to load, the app falls back to the CDN automatically.
