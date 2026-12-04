"""Convert the trained Keras model into the LiteRT model that the API serves.

The API runs the model with LiteRT, which needs about 110 MB of memory
instead of the 750 MB that TensorFlow needs, so it fits a 512 MB instance.
The conversion keeps float32 weights, which give the same probabilities as
the Keras model. Dynamic-range quantization shifted probabilities by up to
0.27 on real field photos, so it is not used.

Run it from the repo root after every retraining, with the packages in
ml/training/requirements.txt installed:

    python ml/training/convert_to_litert.py
"""

from pathlib import Path

import tensorflow as tf


TRAINING_DIR = Path(__file__).resolve().parent
KERAS_MODEL_PATH = TRAINING_DIR / "species_detector_mobilenetv2.h5"
LITERT_MODEL_PATH = TRAINING_DIR / "species_detector_mobilenetv2.tflite"
TEMP_MODEL_PATH = TRAINING_DIR / "species_detector_mobilenetv2.tmp.tflite"

IMAGE_SIZE = 224
NUM_CHANNELS = 3
NUM_CLASSES = 3


def main() -> None:
    model = tf.keras.models.load_model(KERAS_MODEL_PATH, compile=False)

    fixed_input = tf.keras.Input(
        batch_shape=(1, IMAGE_SIZE, IMAGE_SIZE, NUM_CHANNELS),
        dtype=tf.float32,
        name="images",
    )
    fixed_output = model(fixed_input, training=False)
    fixed_model = tf.keras.Model(inputs=fixed_input, outputs=fixed_output)

    converter = tf.lite.TFLiteConverter.from_keras_model(fixed_model)
    converted_model = converter.convert()

    interpreter = tf.lite.Interpreter(model_content=converted_model)
    interpreter.allocate_tensors()

    input_details = interpreter.get_input_details()
    output_details = interpreter.get_output_details()

    input_shape = tuple(input_details[0]["shape"])
    input_signature = tuple(input_details[0]["shape_signature"])
    output_shape = tuple(output_details[0]["shape"])

    print("Input shape:", input_shape)
    print("Input signature:", input_signature)
    print("Output shape:", output_shape)

    expected_input = (1, IMAGE_SIZE, IMAGE_SIZE, NUM_CHANNELS)
    expected_output = (1, NUM_CLASSES)

    if input_shape != expected_input or input_signature != expected_input:
        raise RuntimeError(f"Unexpected model input shape: {input_shape}, {input_signature}")

    if output_shape != expected_output:
        raise RuntimeError(f"Unexpected model output shape: {output_shape}")

    TEMP_MODEL_PATH.write_bytes(converted_model)
    TEMP_MODEL_PATH.replace(LITERT_MODEL_PATH)

    print(f"Wrote {LITERT_MODEL_PATH.relative_to(TRAINING_DIR.parents[1])}")
    print("Model size:", LITERT_MODEL_PATH.stat().st_size, "bytes")


if __name__ == "__main__":
    main()
