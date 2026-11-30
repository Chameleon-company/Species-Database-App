
"""Convert the trained Keras model into the fixed-batch LiteRT model.

The same model is used by the Flask API and browser inference.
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
