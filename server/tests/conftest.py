import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(__file__))


@pytest.fixture(autouse=True)
def _fresh_phone_cache():
    from korjournal import phone_ingest
    phone_ingest.reset_cache()
    yield
    phone_ingest.reset_cache()
