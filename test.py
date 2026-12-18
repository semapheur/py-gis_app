# import json
# from pathlib import Path
#
# from src.bootstrap import get_settings, load_env
# from src.gdal_utils import gdalinfo


import json

from src.script.stanag_1166_parser import parse_stanag_1166_pdf

if __name__ == "__main__":
  # load_env()
  # app_settings = get_settings()
  #
  # ntf_path = Path(
  #  "data/056965205010_01_P001_PAN/17APR18154116-P2AS_R1C1-056965205010_01_P001.TIF"
  # )
  # test = gdalinfo(ntf_path)
  # with open("data/test.json", "w") as file:
  #  json.dump(test, file, indent=2)

  kinds, functions = parse_stanag_1166_pdf(
    "data/stanag_1166(ed6)_standard_ship_designator_system.pdf", output_dir="."
  )
  print(json.dumps(functions, indent=2))
