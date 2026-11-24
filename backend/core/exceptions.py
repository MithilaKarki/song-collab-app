from rest_framework.views import exception_handler


def custom_exception_handler(exc, context):
    response = exception_handler(exc, context)
    if response is None:
        return None

    raw_data = response.data
    code = getattr(exc, "default_code", "API_ERROR").upper()
    message = "Request failed."
    fields = {}

    if isinstance(raw_data, dict):
        if "detail" in raw_data:
            message = str(raw_data["detail"])
            if hasattr(raw_data["detail"], "code"):
                code = str(raw_data["detail"].code).upper()
        else:
            code = "VALIDATION_ERROR"
            message = "Please check the highlighted fields."
            fields = {
                key: [str(err) for err in (val if isinstance(val, list) else [val])]
                for key, val in raw_data.items()
            }
    elif isinstance(raw_data, list):
        message = str(raw_data[0]) if raw_data else message

    response.data = {
        "error": {
            "code": code,
            "message": message,
            "fields": fields,
        }
    }
    return response
