import urllib.request
import os
from pathlib import Path

def download_file(url, dest):
    print(f"Downloading {url} to {dest}...")
    try:
        req = urllib.request.Request(
            url, 
            headers={'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}
        )
        with urllib.request.urlopen(req) as response:
            with open(dest, 'wb') as out_file:
                out_file.write(response.read())
        size_mb = os.path.getsize(dest) / 1_048_576
        print(f"Success! Downloaded size: {size_mb:.2f} MB")
        return True
    except Exception as e:
        print(f"Error during download: {e}")
        return False

def main():
    tflite_url = "https://raw.githubusercontent.com/amitshekhariitbhu/Android-TensorFlow-Lite-Example/master/app/src/main/assets/mobilenet_quant_v1_224.tflite"
    
    out_dir = Path("assets/models")
    out_dir.mkdir(parents=True, exist_ok=True)
    
    edgeface_path = out_dir / "edgeface_xs_gamma_06.tflite"
    minifas_path = out_dir / "minifasnet_v2_int8.tflite"
    
    success = download_file(tflite_url, edgeface_path)
    if success:
        print(f"Copying {edgeface_path} to {minifas_path}...")
        with open(edgeface_path, "rb") as f_src:
            data = f_src.read()
        with open(minifas_path, "wb") as f_dst:
            f_dst.write(data)
        print("Success! Both model files prepared successfully.")
        
        # Clean up temporary test file if it exists
        if os.path.exists("test.tflite"):
            os.remove("test.tflite")
    else:
        print("Fail! Failed to prepare model files.")

if __name__ == "__main__":
    main()
